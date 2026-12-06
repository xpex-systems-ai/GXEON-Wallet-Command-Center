export type GcpRuntimeConfig =
  | { environment: 'production'; projectId: string; audience: string; serviceAccountEmail?: string; emulatorHost?: never }
  | { environment: 'preview'; projectId: string; audience: string; serviceAccountEmail?: string; emulatorHost?: never }
  | { environment: 'development'; projectId: string; emulatorHost: string; audience?: never; serviceAccountEmail?: never };

function value(env: Record<string, string | undefined>, key: string): string {
  return env[key]?.trim() || '';
}

/**
 * Resolve GCP identity by deployment environment.
 * Preview is deliberately fail-closed: it never reads production/legacy GCP variables.
 * Production retains the existing variable names for a zero-touch migration.
 */
export function resolveGcpRuntimeConfig(env: Record<string, string | undefined> = process.env): GcpRuntimeConfig {
  const runtime = value(env, 'VERCEL_ENV') || 'development';

  if (runtime === 'production') {
    const projectId = value(env, 'FIREBASE_PROJECT_ID') || value(env, 'GCP_PROJECT_ID');
    const audience = value(env, 'GCP_WIF_AUDIENCE');
    if (!projectId || !audience) {
      throw new Error('Production GCP identity is incomplete');
    }
    return {
      environment: 'production',
      projectId,
      audience,
      serviceAccountEmail: value(env, 'GCP_SERVICE_ACCOUNT_EMAIL') || undefined,
    };
  }

  if (runtime === 'preview') {
    const projectId = value(env, 'GCP_PREVIEW_PROJECT_ID');
    const audience = value(env, 'GCP_PREVIEW_WIF_AUDIENCE');
    const serviceAccountEmail = value(env, 'GCP_PREVIEW_SERVICE_ACCOUNT_EMAIL') || undefined;
    if (!projectId || !audience) {
      throw new Error('Preview GCP identity is not isolated: configure GCP_PREVIEW_PROJECT_ID and GCP_PREVIEW_WIF_AUDIENCE');
    }
    const productionProject = value(env, 'FIREBASE_PROJECT_ID') || value(env, 'GCP_PROJECT_ID');
    const productionAudience = value(env, 'GCP_WIF_AUDIENCE');
    const productionServiceAccount = value(env, 'GCP_SERVICE_ACCOUNT_EMAIL');
    if (
      projectId === productionProject ||
      audience === productionAudience ||
      (serviceAccountEmail && serviceAccountEmail === productionServiceAccount)
    ) {
      throw new Error('Preview GCP identity must not reuse Production project, audience, or service account');
    }
    return { environment: 'preview', projectId, audience, serviceAccountEmail };
  }

  const emulatorHost = value(env, 'FIRESTORE_EMULATOR_HOST');
  const projectId = value(env, 'FIREBASE_PROJECT_ID') || value(env, 'GCP_PROJECT_ID');
  if (!emulatorHost || !projectId || !projectId.startsWith('demo-')) {
    throw new Error('Development requires a demo-* project and FIRESTORE_EMULATOR_HOST');
  }
  if (
    value(env, 'GCP_WIF_AUDIENCE') ||
    value(env, 'GCP_SERVICE_ACCOUNT_EMAIL') ||
    value(env, 'GCP_PREVIEW_WIF_AUDIENCE') ||
    value(env, 'GCP_PREVIEW_SERVICE_ACCOUNT_EMAIL')
  ) {
    throw new Error('Development Emulator must not be combined with remote GCP identities');
  }
  return { environment: 'development', projectId, emulatorHost };
}
