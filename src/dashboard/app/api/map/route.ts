import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { scanProject } from '../../../../discovery/scanner.js';

export function GET(request: NextRequest) {
  const cwd = request.nextUrl.searchParams.get('cwd') ?? process.cwd();
  try {
    const map = scanProject(cwd);
    return NextResponse.json(map);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
