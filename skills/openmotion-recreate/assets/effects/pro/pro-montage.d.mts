export declare const MONTAGE_SCHEMA: string;
export declare const PRESET_ENERGY: Record<string, string>;
export declare function buildScenes(duration: number, cuts: number[], minLen?: number): { start: number; end: number }[];
export declare function parseSceneTimes(stderr: string): number[];
export declare function detectScenes(video: string, options?: any): any;
export declare function motionScore(grayFrames: any[], width: number, height: number, fps: number, start: number, end: number): number;
export declare function buildMontagePlan(audioTimeline: any, shots?: any[], options?: any): any;
export declare function patchSegment(plan: any, patch: any): any;
