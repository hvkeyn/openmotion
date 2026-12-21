export declare const RIFE_PLAN_SCHEMA: string;
export declare function speedAt(keypoints: { t: number; speed: number }[], t: number): number;
export declare function buildRifePlan(input: any): any;
export declare function dedupeGrayFrames(frames: (Uint8Array | number[])[], threshold?: number): { unique: number[]; duplicateFlags: boolean[]; diffs: number[]; duplicates: number };
export declare function buildBeatSpeedCurve(audioTimeline: any, options?: { fps?: number; slowmoFactor?: number; whipFactor?: number; leadFrames?: number }): any;
export declare function rifeCacheSignature(input: any): string;
export declare function poolIndexForSourceFrame(sourceFrame: number, uniqueIndices: number[], poolCount: number): number;
export declare function defaultRifePaths(): { exe: string; model: string };
export declare function retimeWithRife(input: any): any;
