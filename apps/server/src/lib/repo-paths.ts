/** Whether `target` is `path` or inside it. `''` is the whole repo. */
export const isIn = (target: string, path: string) => path === '' || target === path || target.startsWith(`${path}/`);

/** Whether two paths are the same, or one is inside the other. */
export const overlaps = (a: string, b: string) => isIn(a, b) || isIn(b, a);
