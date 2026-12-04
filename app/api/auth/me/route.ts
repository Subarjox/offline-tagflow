import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, SESSION_COOKIE_NAME } from '@/lib/auth';

export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);
    const res = NextResponse.json({ user });
    if (!user && req.cookies.has(SESSION_COOKIE_NAME)) {
      // Clear stale/invalid session cookie so middleware won't block /login
      res.cookies.delete(SESSION_COOKIE_NAME);
    }
    return res;
  } catch (err: any) {
    console.error('[auth/me] error:', err);
    return NextResponse.json({ user: null, error: err.message }, { status: 500 });
  }
}
