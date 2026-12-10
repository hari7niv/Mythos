"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildCspPolicy = buildCspPolicy;
function buildCspPolicy(opts) {
    if (opts.isDev && opts.devServerUrl) {
        let httpOrigin = 'http://localhost:5173';
        let wsOrigin = 'ws://localhost:5173';
        try {
            const u = new URL(opts.devServerUrl);
            httpOrigin = u.origin;
            wsOrigin = `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}`;
        }
        catch {
            // Fallback to default Vite dev origin
        }
        const directives = [
            `default-src 'self' ${httpOrigin}`,
            `script-src 'self' 'unsafe-inline' ${httpOrigin}`,
            `style-src 'self' 'unsafe-inline' ${httpOrigin}`,
            `img-src 'self' data: ${httpOrigin}`,
            `font-src 'self' ${httpOrigin}`,
            `connect-src 'self' ${httpOrigin} ${wsOrigin}`,
            "object-src 'none'",
            "base-uri 'self'",
        ];
        if (opts.includeFrameAncestors) {
            directives.push("frame-ancestors 'none'");
        }
        return directives.join('; ');
    }
    const directives = [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'none'",
        "object-src 'none'",
        "base-uri 'self'",
    ];
    if (opts.includeFrameAncestors) {
        directives.push("frame-ancestors 'none'");
    }
    return directives.join('; ');
}
