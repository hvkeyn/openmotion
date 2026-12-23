export declare const UPSCALE_SCHEMA: string;
export declare const UPSCALE_MODEL: string;
export declare const UPSCALE_SCALE: number;
export declare const UPSCALE_RESAMPLE: string;
export declare function defaultUpscalerPaths(): { exe: string; modelsDir: string; model: string };
export declare function upscaleCacheSignature(input: any): string;
export declare function upscaleTargetHeight(sourceWidth: number, sourceHeight: number, targetWidth: number): number;
export declare function upscaleVideo(options: any): Promise<any>;
