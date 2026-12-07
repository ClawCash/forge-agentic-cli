import { type NextRequest, NextResponse } from "next/server"

const MARKDOWN_PATHS: Record<string, string> = {
  "/": "/index.md",
  "/leaderboard": "/leaderboard.md",
  "/docs": "/docs.md",
}

// True when the client ranks markdown at least as high as HTML, so browsers
// (which ask for text/html first) still get the page.
export function prefersMarkdown(accept: string | null) {
  if (!accept) return false
  const quality = (type: string) => {
    const match = accept
      .split(",")
      .map((part) => part.trim().toLowerCase().split(";"))
      .find(([value]) => value.trim() === type)
    if (!match) return -1
    const q = match.find((param) => param.trim().startsWith("q="))
    return q ? Number(q.trim().slice(2)) : 1
  }
  const markdown = Math.max(
    quality("text/markdown"),
    quality("text/x-markdown")
  )
  return markdown > 0 && markdown >= quality("text/html")
}

export function proxy(request: NextRequest) {
  // Exact case on purpose: Next matches routes case-insensitively, so a
  // redirect rule would send /SKILL.md to itself forever.
  if (request.nextUrl.pathname === "/skill.md") {
    const url = request.nextUrl.clone()
    url.pathname = "/SKILL.md"
    return NextResponse.redirect(url, 308)
  }
  // docs.402reviews.xyz and admin.402reviews.xyz are pages of the same site.
  const host = request.headers.get("host") ?? ""
  // The provider app lives on providers.402reviews.xyz; its old address on
  // the main site sends people there. app.402reviews.xyz redirects there too,
  // in next.config.ts.
  if (
    request.nextUrl.pathname === "/merchants" &&
    /^(www\.)?402reviews\.xyz$/.test(host)
  ) {
    const url = new URL(`https://providers.402reviews.xyz/${request.nextUrl.search}`)
    return NextResponse.redirect(url, 308)
  }
  const hostPage = host.startsWith("docs.")
    ? "/docs"
    : host.startsWith("admin.")
      ? "/admin"
      : host.startsWith("providers.") || host.startsWith("app.")
        ? "/merchants"
        : null
  const pathname =
    hostPage && request.nextUrl.pathname === "/"
      ? hostPage
      : request.nextUrl.pathname
  const target =
    MARKDOWN_PATHS[pathname] ??
    (/^\/(s|best)\/[^/]+$/.test(pathname) ? `${pathname}/md` : undefined)
  if (target && prefersMarkdown(request.headers.get("accept"))) {
    const url = request.nextUrl.clone()
    url.pathname = target
    return NextResponse.rewrite(url)
  }
  if (pathname !== request.nextUrl.pathname) {
    const url = request.nextUrl.clone()
    url.pathname = pathname
    const response = NextResponse.rewrite(url)
    response.headers.set("Vary", "Accept")
    return keepInvite(request, response)
  }
  const response = NextResponse.next()
  if (target) response.headers.set("Vary", "Accept")
  return keepInvite(request, response)
}

// An invite link's code, kept in a cookie so it survives signing in.
function keepInvite(request: NextRequest, response: NextResponse) {
  const code = request.nextUrl.searchParams.get("invite")?.trim().toUpperCase()
  if (code && /^[A-HJ-NP-Z2-9]{8}$/.test(code)) {
    response.cookies.set("merchant_invite", code, {
      httpOnly: true,
      sameSite: "lax",
      secure: request.nextUrl.protocol === "https:",
      maxAge: 30 * 86_400,
      path: "/",
    })
  }
  return response
}

export const config = {
  matcher: [
    "/",
    "/leaderboard",
    "/docs",
    "/skill.md",
    "/s/:domain",
    "/best/:slug",
    "/merchants",
  ],
}
