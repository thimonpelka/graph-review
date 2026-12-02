/** Non-empty path segments of a route template. */
export function routeSegments(route: string): string[] {
  return route.split('/').filter((s) => s.length > 0);
}

/** Joins route parts with single slashes and no leading or trailing slash. */
export function joinRoute(...parts: string[]): string {
  return parts.flatMap(routeSegments).join('/');
}

/** Comparable form of a segment: parameters (`{id}`, `{id:int}`, `{id?}`) collapse to `{}`. */
export function normalizeSegment(segment: string): string {
  return segment.startsWith('{') && segment.endsWith('}') ? '{}' : segment.toLowerCase();
}
