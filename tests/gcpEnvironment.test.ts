import { afterEach, describe, expect, it } from 'vitest';
import { resolveGcpRuntimeConfig } from '../api/_gcpEnvironment.js';

const original = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in original)) delete process.env[key];
  }
  Object.assign(process.env, original);
});

describe('GCP runtime identity isolation', () => {
  it('keeps Production on the existing production variables', () => {
    expect(resolveGcpRuntimeConfig({
      VERCEL_ENV: 'production',
      FIREBASE_PROJECT_ID: 'prod-project',
      GCP_WIF_AUDIENCE: '//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/prod/providers/vercel',
      GCP_SERVICE_ACCOUNT_EMAIL: 'prod@prod-project.iam.gserviceaccount.com',
    })).toMatchObject({ environment: 'production', projectId: 'prod-project' });
  });

  it('requires dedicated Preview project and audience', () => {
    expect(() => resolveGcpRuntimeConfig({
      VERCEL_ENV: 'preview',
      FIREBASE_PROJECT_ID: 'prod-project',
      GCP_WIF_AUDIENCE: 'production-audience',
    })).toThrow(/Preview GCP identity is not isolated/);
  });

  it('uses Preview-only identity when configured', () => {
    expect(resolveGcpRuntimeConfig({
      VERCEL_ENV: 'preview',
      FIREBASE_PROJECT_ID: 'prod-project',
      GCP_WIF_AUDIENCE: 'production-audience',
      GCP_SERVICE_ACCOUNT_EMAIL: 'prod@prod-project.iam.gserviceaccount.com',
      GCP_PREVIEW_PROJECT_ID: 'preview-project',
      GCP_PREVIEW_WIF_AUDIENCE: 'preview-audience',
      GCP_PREVIEW_SERVICE_ACCOUNT_EMAIL: 'preview@preview-project.iam.gserviceaccount.com',
    })).toMatchObject({ environment: 'preview', projectId: 'preview-project', audience: 'preview-audience' });
  });

  it('rejects Preview reuse of Production project', () => {
    expect(() => resolveGcpRuntimeConfig({
      VERCEL_ENV: 'preview',
      FIREBASE_PROJECT_ID: 'same-project',
      GCP_WIF_AUDIENCE: 'prod-audience',
      GCP_PREVIEW_PROJECT_ID: 'same-project',
      GCP_PREVIEW_WIF_AUDIENCE: 'preview-audience',
    })).toThrow(/must not reuse Production project/);
  });

  it('rejects Preview reuse of Production audience or service account', () => {
    expect(() => resolveGcpRuntimeConfig({
      VERCEL_ENV: 'preview',
      GCP_PROJECT_ID: 'prod-project',
      GCP_WIF_AUDIENCE: 'shared-audience',
      GCP_SERVICE_ACCOUNT_EMAIL: 'shared@prod-project.iam.gserviceaccount.com',
      GCP_PREVIEW_PROJECT_ID: 'preview-project',
      GCP_PREVIEW_WIF_AUDIENCE: 'shared-audience',
      GCP_PREVIEW_SERVICE_ACCOUNT_EMAIL: 'preview@preview-project.iam.gserviceaccount.com',
    })).toThrow(/must not reuse Production project, audience, or service account/);
  });

  it('requires a demo project and Emulator in Development', () => {
    expect(resolveGcpRuntimeConfig({
      VERCEL_ENV: 'development',
      FIREBASE_PROJECT_ID: 'demo-gxeon',
      FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
    })).toMatchObject({ environment: 'development', projectId: 'demo-gxeon' });

    expect(() => resolveGcpRuntimeConfig({
      VERCEL_ENV: 'development',
      FIREBASE_PROJECT_ID: 'production-project',
      FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
    })).toThrow(/demo-\*/);
  });

  it('rejects remote identities in Development', () => {
    expect(() => resolveGcpRuntimeConfig({
      VERCEL_ENV: 'development',
      FIREBASE_PROJECT_ID: 'demo-gxeon',
      FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
      GCP_WIF_AUDIENCE: 'remote-audience',
    })).toThrow(/must not be combined with remote GCP identities/);
  });
});
