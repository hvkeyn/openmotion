export declare const HEAL_PATCH_SCHEMA: string;
export declare function healPresetOverrides(qaReport: any, currentOverrides?: any, options?: { iteration?: number }): any;
export declare function renderWithSelfHealing(options: {
  render: (overrides: any, iteration: number) => Promise<any> | any;
  audit: (video: any, iteration: number) => Promise<any> | any;
  maxIterations?: number; initialOverrides?: any; onIteration?: (entry: any) => any;
}): Promise<any>;
