export declare const PRO_RUN_SCHEMA: string;
export declare function resolveRenderTempDir(workDir: string, options?: { minFreeGB?: number; tmpdirPath?: string; availableGB?: number }): { tempDir: string; redirected: boolean; availableGB: number };
export declare function parseProArgs(argv: string[]): any;
export declare function buildRunConfig(args: any): any;
export declare function buildDefaultTimeline(duration: number, options?: { step?: number }): any;
export declare function checkDeps(options?: { python?: string; ffmpeg?: string; ffprobe?: string; rife?: string }): { ready: boolean; checks: { name: string; ok: boolean; detail: string; install: string }[] };
export declare function runPipeline(config: any): Promise<any>;
