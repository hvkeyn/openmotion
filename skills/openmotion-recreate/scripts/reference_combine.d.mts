export declare function lumaPeaks(gray: Uint8Array | number[], width: number, height: number, fps: number): {
  fps: number; frames: number; mean: number; sd: number; peaks: { t: number; luma: number }[];
};
export declare function buildEditPlan(profile: unknown, suggestions: unknown, pro?: unknown): Record<string, any>;
