declare const __TEST__: boolean;
declare const __ICON_ON__: string | Record<string, string>;
declare const __ICON_OFF__: string | Record<string, string>;
/** Firefox content scripts: copies an object into the page so page code can read it. */
declare function cloneInto<T>(obj: T, target: object, options?: { cloneFunctions?: boolean; wrapReflectors?: boolean }): T;
