import { NextRequest, NextResponse } from 'next/server'
import { getApiUser, unauthorizedResponse, forbiddenResponse } from '@/lib/api-auth'
import { extractRequestToken } from '@/lib/app-jwt'
import { nestFetchAsUser } from '@/lib/nest-api'

/**
 * Akses halaman per user (Pengaturan Users → Akses per Role → Per halaman).
 *
 * Disimpan di `users.page_overrides` ({ add, remove }) — mekanisme yang sama
 * yang dibaca backend saat menghitung pageIds, jadi middleware navigasi,
 * `requirePage`, dan sidebar langsung mengikutinya.
 */
async function requireAdmin(req: NextRequest) {
  const user = await getApiUser(req)
  if (!user) return unauthorizedResponse()
  if (!user.isAdmin) return forbiddenResponse('Hanya Admin yang dapat mengatur akses halaman')
  return null
}

// GET /api/admin/page-users → { ok, map: { [pageId]: { add: User[], remove: User[] } } }
export async function GET(req: NextRequest) {
  const denied = await requireAdmin(req)
  if (denied) return denied
  const { status, body } = await nestFetchAsUser('/access/page-users', extractRequestToken(req))
  if (status !== 200) {
    return NextResponse.json({ ok: false, error: body?.message || 'Gagal memuat akses per user' }, { status })
  }
  return NextResponse.json({ ok: true, map: body?.map || {} })
}

// PUT /api/admin/page-users { pageId, userIds, revokedUserIds }
export async function PUT(req: NextRequest) {
  const denied = await requireAdmin(req)
  if (denied) return denied
  try {
    const reqBody = await req.json()
    const pageId = typeof reqBody?.pageId === 'string' ? reqBody.pageId.trim() : ''
    if (!pageId) return NextResponse.json({ ok: false, error: 'pageId wajib diisi' }, { status: 400 })
    if (!Array.isArray(reqBody?.userIds) || !Array.isArray(reqBody?.revokedUserIds)) {
      return NextResponse.json({ ok: false, error: 'userIds dan revokedUserIds wajib berupa array' }, { status: 400 })
    }
    const { status, body } = await nestFetchAsUser(`/access/page-users/${encodeURIComponent(pageId)}`, extractRequestToken(req), {
      method: 'PUT',
      body: JSON.stringify({ userIds: reqBody.userIds, revokedUserIds: reqBody.revokedUserIds }),
    })
    if (status !== 200) {
      return NextResponse.json({ ok: false, error: body?.message || 'Gagal menyimpan akses per user' }, { status })
    }
    return NextResponse.json({ ok: true })
  } catch (e: unknown) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : 'Gagal menyimpan akses per user' }, { status: 500 })
  }
}
