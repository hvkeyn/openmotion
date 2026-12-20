export declare const REFERENCE_PROFILE_SCHEMA: string;
export declare function buildReferenceProfile(input: {
  probe: Record<string, unknown>;
  cuts?: Record<string, unknown>;
  events?: Record<string, unknown>;
  outline?: Record<string, unknown>;
  look?: unknown;
}): Record<string, any>;
