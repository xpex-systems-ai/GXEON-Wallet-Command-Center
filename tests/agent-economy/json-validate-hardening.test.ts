import { describe, expect, it } from 'vitest';
import { executeJsonValidateWorker, type JsonValidateInput } from '../../src/agent-economy/workers/jsonValidateWorker.js';

const validate = (payload: unknown, schema: unknown) =>
  executeJsonValidateWorker({ payload, schema: schema as JsonValidateInput['schema'] });

describe('JSON Validate independent audit regressions B1-B5', () => {
  it.each(['toString','constructor','hasOwnProperty','__proto__'])('rejects inherited required field %s', field => {
    expect(validate({}, { required: [field] }).valid).toBe(false);
    expect(validate(JSON.parse(JSON.stringify({ [field]: 1 })), { required: [field] }).valid).toBe(true);
  });
  it.each(['minimum','enum','additionalProperties','pattern','$ref'])('fails closed on unsupported root keyword %s', keyword => {
    expect(validate({ id: -5 }, { [keyword]: true })).toMatchObject({valid:false, errors:['UNSUPPORTED_SCHEMA_KEYWORD: '+keyword]});
  });
  it.each(['minimum','enum','pattern','$ref','required'])('fails closed on unsupported property keyword %s even if absent', keyword => {
    expect(validate({}, {properties:{id:{[keyword]:true}}})).toMatchObject({valid:false, errors:['UNSUPPORTED_SCHEMA_KEYWORD: '+keyword]});
  });
  it.each([null, 'schema', 5, [], {required:5}, {required:[1]}, {properties:null}, {properties:{id:null}}, {properties:{id:[]}}, {type:null}, {properties:{id:{type:5}}}].map(schema => ({schema})))('returns invalid for malformed or unsupported schema %#', ({schema}) => {
    expect(validate({}, schema).valid).toBe(false);
  });
  it('rejects unsupported integer rather than silently approximating it', () => {
    expect(validate(1, {type:'integer'})).toMatchObject({valid:false,errors:['UNSUPPORTED_SCHEMA_TYPE']});
  });
  it('does not type-check inherited absent properties', () => {
    expect(validate({}, {properties:{constructor:{type:'object'},toString:{type:'number'}}}).valid).toBe(true);
  });
  it('checks own properties and all supported root types', () => {
    expect(validate({id:'1'}, {properties:{id:{type:'number'}}}).valid).toBe(false);
    expect(validate({id:1}, {type:'object',required:['id'],properties:{id:{type:'number'}}}).valid).toBe(true);
    for (const [payload,type] of [[{},'object'],[[],'array'],['"text"','string'],[2,'number'],[true,'boolean'],[null,'null']] as const) {
      expect(validate(payload,{type}).valid).toBe(true);
    }
  });
  it('preserves syntax-only and empty schema behavior', () => {
    expect(validate('{"id":1}', undefined).valid).toBe(true);
    expect(validate('{"id":', undefined).valid).toBe(false);
    expect(validate({}, {}).valid).toBe(true);
  });
});
