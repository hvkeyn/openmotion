export declare const PRO_QA_SCHEMA: string;
export declare const DEFAULT_THRESHOLDS: Record<string, number>;
export declare function analyzeFrame(rgba: Uint8Array | Uint8ClampedArray, options: {
  width: number; height: number; mask?: Uint8Array | null; preset?: string | null; peak?: boolean; thresholds?: Record<string, number>;
}): Record<string, any>;
export declare function auditFrames(framesDir: string, presetTimeline?: any[], options?: { thresholds?: Record<string, number> }): Promise<Record<string, any>>;
