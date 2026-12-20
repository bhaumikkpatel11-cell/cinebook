export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | '*';

export type RouteAuth = 'public' | 'optional' | 'user' | 'admin';

export interface RateLimitRule {
  points: number;
  windowSec: number;
  by: 'ip' | 'user';
}

export interface RouteDef {
  method?: HttpMethod;
  path: string;
  prefix?: boolean;
  target: string;
  targetDefault?: string;
  rewrite?: [from: string, to: string];
  auth: RouteAuth;
  rateLimit?: RateLimitRule;
  ws?: boolean;
}

export interface CompiledRoute extends RouteDef {
  method: HttpMethod;
  prefix: boolean;
  targetUrl: string;
  targetUrls: string[];
  segments: string[];
}
