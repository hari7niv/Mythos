import path from 'path';

export interface NetworkGuardConfig {
  isDev: boolean;
  devServerUrl?: string;
  appRootDir?: string;
  localOnly: boolean;
  blockAllNetwork?: boolean;
  allowedProviderOrigins: string[];
}

export interface SessionRequestDetails {
  url: string;
  resourceType?: string;
}

export interface RequestDecision {
  allowed: boolean;
  reason: string;
}

function getOriginSafe(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).origin.toLowerCase();
  } catch {
    return null;
  }
}

function isPathInsideRoot(fileUrl: string, rootDir: string): boolean {
  try {
    const parsed = new URL(fileUrl);
    if (parsed.protocol !== 'file:') return false;
    let decoded = decodeURIComponent(parsed.pathname);
    // On Windows file:///C:/... produces leading /C:/...
    if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(decoded)) {
      decoded = decoded.slice(1);
    }
    const resolvedTarget = path.resolve(decoded);
    const resolvedRoot = path.resolve(rootDir);
    const rel = path.relative(resolvedRoot, resolvedTarget);
    return (
      rel === '' ||
      (!rel.startsWith('..') && !path.isAbsolute(rel))
    );
  } catch {
    return false;
  }
}

export function buildAllowedProviderOrigins(
  providerUrls: string[],
  trustedLanHosts: string[] = []
): string[] {
  const origins = new Set<string>();
  for (const raw of providerUrls) {
    const origin = getOriginSafe(raw);
    if (origin) origins.add(origin);
  }
  for (const hostEntry of trustedLanHosts) {
    const cleaned = hostEntry
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/.*$/, '')
      .toLowerCase();
    if (!cleaned) continue;
    origins.add(`http://${cleaned}`);
    origins.add(`https://${cleaned}`);
  }
  return Array.from(origins);
}

export function shouldAllowSessionRequest(
  details: SessionRequestDetails,
  config: NetworkGuardConfig
): RequestDecision {
  const rawUrl = details.url || '';
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: 'Blocked malformed URL request.' };
  }

  const protocol = parsed.protocol.toLowerCase();

  // Internal Chromium / inline asset schemes needed by Tiptap & font/image rendering
  if (protocol === 'data:' || protocol === 'blob:' || rawUrl === 'about:blank') {
    return { allowed: true, reason: 'Local data/blob resource.' };
  }

  // DevTools allowed strictly in dev mode
  if (
    config.isDev &&
    (protocol === 'devtools:' || protocol === 'chrome-devtools:')
  ) {
    return { allowed: true, reason: 'DevTools allowed in development.' };
  }

  // App bundle files
  if (protocol === 'file:') {
    if (!config.appRootDir || isPathInsideRoot(rawUrl, config.appRootDir)) {
      return { allowed: true, reason: 'Bundled app file.' };
    }
    return {
      allowed: false,
      reason: 'Blocked file:// access outside the application directory.',
    };
  }

  // Vite dev server & HMR websocket allowed strictly in dev mode
  if (config.isDev && config.devServerUrl) {
    try {
      const devParsed = new URL(config.devServerUrl);
      const sameHostPort =
        parsed.host.toLowerCase() === devParsed.host.toLowerCase() &&
        (protocol === 'http:' ||
          protocol === 'https:' ||
          protocol === 'ws:' ||
          protocol === 'wss:');
      if (sameHostPort) {
        return { allowed: true, reason: 'Vite dev server request.' };
      }
    } catch {
      // Ignore invalid devServerUrl
    }
  }

  // The renderer itself communicates strictly via typed IPC (never raw fetch/XHR/WS)
  const rType = (details.resourceType || '').toLowerCase();
  if (rType === 'xhr' || rType === 'fetch' || rType === 'websocket') {
    return {
      allowed: false,
      reason: 'Renderer network requests are blocked; use IPC backend.',
    };
  }

  if (config.blockAllNetwork) {
    return {
      allowed: false,
      reason: 'All outbound network traffic is blocked ("Block all network" is enabled).',
    };
  }

  if (config.localOnly) {
    const reqOrigin = parsed.origin.toLowerCase();
    const isProviderHost = config.allowedProviderOrigins.some((allowedOrigin) => {
      try {
        const ao = new URL(allowedOrigin);
        if (ao.port) {
          return ao.origin.toLowerCase() === reqOrigin;
        }
        return (
          ao.protocol.toLowerCase() === protocol &&
          ao.hostname.toLowerCase() === parsed.hostname.toLowerCase()
        );
      } catch {
        return false;
      }
    });

    if (isProviderHost) {
      return { allowed: true, reason: 'Configured provider host.' };
    }

    return {
      allowed: false,
      reason: `Blocked outbound request to "${parsed.host}" while Local-only mode is enabled.`,
    };
  }

  return { allowed: true, reason: 'Outbound network allowed (Local-only off).' };
}

export function isAllowedNavigationTarget(
  targetUrl: string,
  opts: { isDev: boolean; devServerUrl?: string; appHtmlPath?: string }
): boolean {
  try {
    const target = new URL(targetUrl);
    if (opts.isDev && opts.devServerUrl) {
      const dev = new URL(opts.devServerUrl);
      return target.origin.toLowerCase() === dev.origin.toLowerCase();
    }
    if (opts.appHtmlPath && target.protocol === 'file:') {
      let decoded = decodeURIComponent(target.pathname);
      if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(decoded)) {
        decoded = decoded.slice(1);
      }
      return path.resolve(decoded) === path.resolve(opts.appHtmlPath);
    }
  } catch {
    return false;
  }
  return false;
}
