export interface JsonValidateInput {
  payload: unknown;
  schema?: {
    type?: string;
    required?: string[];
    properties?: Record<string, { type?: string }>;
  };
}

export interface JsonValidateWorkerOutput {
  valid: boolean;
  errors: string[];
  details: {
    parsedType: string;
    byteLength: number;
    keyCount?: number;
  };
}

const supportedTypes = new Set(['object', 'array', 'string', 'number', 'boolean', 'null']);
const own = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

// Validate the declared subset before applying it. Never silently accept unknown constraints.
function schemaError(schema: unknown): string | undefined {
  if (!record(schema)) return 'INVALID_SCHEMA: expected an object';
  for (const key of Object.keys(schema)) {
    if (!['type', 'required', 'properties'].includes(key)) return 'UNSUPPORTED_SCHEMA_KEYWORD: ' + key;
  }
  if (own(schema, 'type') && (typeof schema.type !== 'string' || !supportedTypes.has(schema.type))) {
    return 'UNSUPPORTED_SCHEMA_TYPE';
  }
  if (own(schema, 'required') && (!Array.isArray(schema.required) ||
      !schema.required.every(field => typeof field === 'string'))) {
    return 'INVALID_SCHEMA: required must be an array of strings';
  }
  if (own(schema, 'properties')) {
    if (!record(schema.properties)) return 'INVALID_SCHEMA: properties must be an object';
    for (const definition of Object.values(schema.properties)) {
      if (!record(definition)) return 'INVALID_SCHEMA: property definition must be an object';
      for (const key of Object.keys(definition)) {
        if (key !== 'type') return 'UNSUPPORTED_SCHEMA_KEYWORD: ' + key;
      }
      if (own(definition, 'type') && (typeof definition.type !== 'string' || !supportedTypes.has(definition.type))) {
        return 'UNSUPPORTED_SCHEMA_TYPE';
      }
    }
  }
  return undefined;
}

export function executeJsonValidateWorker(input: JsonValidateInput): JsonValidateWorkerOutput {
  const errors: string[] = [];
  let parsed: unknown = input.payload;
  let byteLength: number;

  if (typeof input.payload === 'string') {
    byteLength = Buffer.byteLength(input.payload, 'utf8');
    try {
      parsed = JSON.parse(input.payload);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        valid: false,
        errors: [`Invalid JSON syntax: ${msg}`],
        details: {
          parsedType: 'unparseable_string',
          byteLength,
        },
      };
    }
  } else {
    try {
      byteLength = Buffer.byteLength(JSON.stringify(input.payload ?? null), 'utf8');
    } catch {
      byteLength = 0;
    }
  }

  const parsedType = Array.isArray(parsed) ? 'array' : parsed === null ? 'null' : typeof parsed;
  let keyCount: number | undefined;

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    keyCount = Object.keys(parsed).length;
  }

  // Schema validation
  const invalidSchema = input.schema === undefined ? undefined : schemaError(input.schema);
  if (invalidSchema) errors.push(invalidSchema);
  if (!invalidSchema && input.schema !== undefined) {
    const { type, required, properties } = input.schema;

    if (type && type !== parsedType) {
      errors.push(`Type mismatch: expected '${type}', received '${parsedType}'`);
    }

    if (required && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      for (const field of required) {
        if (!own(obj, field) || obj[field] === undefined) {
          errors.push(`Missing required field: '${field}'`);
        }
      }
    }

    if (properties && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      for (const [propName, propDef] of Object.entries(properties)) {
        if (own(obj, propName) && obj[propName] !== undefined && propDef.type) {
          const val = obj[propName];
          const valType = Array.isArray(val) ? 'array' : val === null ? 'null' : typeof val;
          if (valType !== propDef.type) {
            errors.push(
              `Property '${propName}' type mismatch: expected '${propDef.type}', received '${valType}'`
            );
          }
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    details: {
      parsedType,
      byteLength,
      keyCount,
    },
  };
}
