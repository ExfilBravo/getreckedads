declare const __TEST__: boolean;
/** Firefox content scripts: copies an object into the page so page code can read it. */
declare function cloneInto<T>(obj: T, target: object, options?: { cloneFunctions?: boolean; wrapReflectors?: boolean }): T;
