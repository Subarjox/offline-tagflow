import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

const AUTH_SECRET =
  process.env.AUTH_SECRET ||
  process.env.JWT_SECRET ||
  'asset-detection-super-secret-key-change-in-prod-2026';

async function verifySessionTokenEdge(token: string): Promise<boolean> {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payload, sig] = parts;
    if (!payload || !sig) return false;

    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(AUTH_SECRET),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const mac = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
    const expectedSig = btoa(String.fromCharCode(...new Uint8Array(mac)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    if (sig !== expectedSig) return false;

    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const jsonStr = new TextDecoder().decode(
      Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
    );
    const data = JSON.parse(jsonStr);
    return Boolean(data.userId && data.exp && data.exp > Math.floor(Date.now() / 1000));
  } catch {
    return false;
  }
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 1. Static resources and files to always allow
  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon.ico') ||
    pathname.includes('.') // static files like .png, .mjs, .svg, etc.
  ) {
    return NextResponse.next();
  }

  // 2. Public API routes (auth endpoints, health check)
  if (pathname.startsWith('/api/auth') || pathname === '/api/health') {
    return NextResponse.next();
  }

  // 3. Verify signed session token + expiration from cookie
  const token = request.cookies.get('asset_session')?.value;
  const hasValidSession = token ? await verifySessionTokenEdge(token) : false;

  // If someone attempts to access /register directly, redirect to login
  if (pathname === '/register') {
    return NextResponse.redirect(new URL('/login?notice=registration_disabled', request.url));
  }

  const isAuthPage = pathname === '/login';

  // 4. If logged-in user visits /login, redirect to dashboard /
  if (hasValidSession && isAuthPage) {
    return NextResponse.redirect(new URL('/', request.url));
  }

  // 5. If unauthenticated user tries to access any page, purge stale cookie and redirect to /login
  if (!hasValidSession && !isAuthPage) {
    if (pathname.startsWith('/api/')) {
      const res = NextResponse.json({ error: 'Unauthorized. Please login.' }, { status: 401 });
      if (token) res.cookies.delete('asset_session');
      return res;
    }
    const res = NextResponse.redirect(new URL('/login', request.url));
    if (token) res.cookies.delete('asset_session');
    return res;
  }

  const res = NextResponse.next();
  if (!hasValidSession && token) {
    res.cookies.delete('asset_session');
  }
  return res;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
