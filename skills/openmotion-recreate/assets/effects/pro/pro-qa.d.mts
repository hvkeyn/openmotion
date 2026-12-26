export declare const PRO_QA_SCHEMA: string;
export declare const DEFAULT_THRESHOLDS: Record<string, any>;
export declare function laplacianVarianceFromLuma(luma: Float32Array | number[], width: number, height: number): number;
export declare function laplacianVariance(rgba: Uint8Array | Uint8ClampedArray, options: { width: number; height: number }): number;
export declare function analyzeFrame(rgba: Uint8Array | Uint8ClampedArray, options: {
  width: number; height: number; mask?: Uint8Array | null; preset?: string | null; peak?: boolean; thresholds?: Record<string, any> | any;
      referenceRgba?: Uint8Array | Uint8ClampedArray | null; referenceSharpness?: number | null; sharpnessExempt?: boolean;
}): Record<string, any>;
export declare function auditFrames(framesDir: string, presetTimeline?: any[], options?: { thresholds?: Record<string, any> | any }): Promise<Record<string, any>>;
export declare function selectPreflightTimes(timeline?: any[], duration?: number, options?: { max?: number }): number[];
