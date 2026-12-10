'use client'

/**
 * Tab "Akses Halaman" — halaman apa saja yang muncul (dan boleh dibuka) per role.
 *
 * Tata letak:
 *  - Desktop: dua panel. Kiri daftar role (jumlah user + jumlah halaman), kanan
 *    daftar halaman per kelompok dengan sakelar. Bilah simpan menempel di bawah.
 *  - Mobile: dua langkah — pilih role, lalu atur halaman (tombol kembali).
 *  - Mode "Per halaman": ringkasan baca-saja, satu halaman dibuka oleh role apa
 *    saja. Diambil dari peta semua role (`GET /api/admin/role-pages` tanpa
 *    parameter), jadi tidak butuh endpoint baru.
 *
 * Akses per user: selain lewat role, setiap halaman bisa dibuka untuk user
 * tertentu (atau user tertentu dikecualikan) tanpa mengubah rolenya. Disimpan
 * di `users.page_overrides` lewat `/api/admin/page-users`, langsung saat
 * tombol Simpan di modal "Akses per user" ditekan (terpisah dari bilah simpan
 * role). Pengecualian mengalahkan izin role.
 *
 * Pengaturan tema dan tampilan Grup/Rata sidebar tetap disimpan bersama akses
 * halaman (satu PUT), tetapi dipindah ke modal "Tema dan sidebar" supaya bilah
 * utama hanya berisi hal yang paling sering diubah.
 */

import { useState, useEffect, useMemo } from 'react'
import Swal from 'sweetalert2'
import Select, { type StylesConfig, type MultiValue } from 'react-select'
import { MENU_GROUPS, PAGE_LABELS, type MenuGroupDef } from '@/lib/sidebar-menu'
import { formatRoleDisplay } from '@/lib/auth'
import { canAccessPage } from '@/lib/page-requirements'
import Button from '@/components/ui/Button'
import { Modal, ModalHeader, ModalBody, ModalFooter } from '@/components/ui/Modal'
import { useModalBlur } from '@/components/ModalBlurProvider'
import { Spinner } from '@/components/ui/Spinner'
import { useIsMobile } from '@/hooks/use-breakpoint'
import { RiArrowDropDownFill } from 'react-icons/ri'
import SearchableSelect, { type Option } from '@/components/ui/SearchableSelect'
import type { ThemeMode } from '@/lib/theme-roles'

const ADMIN_ROLES = new Set(['ADMIN', 'ADMINISTRATOR'])

// Serialize the editable state (pages + flat groups) into a stable string so we
// can detect unsaved changes regardless of Set iteration order.
const snapshot = (pages: Set<string>, flat: Set<string>) =>
  JSON.stringify({ p: [...pages].sort(), f: [...flat].sort() })

interface UserItem {
  id?: number | string
  roles?: string[]
  role?: string
  nama?: string
  nama_lengkap?: string
  username?: string
  nip?: string
  nisn?: string
}

/** User yang diberi / dikecualikan per halaman (dari `users.page_overrides`). */
interface PageUserRef {
  id: string
  nama: string
  nip?: string
  role?: string
  aktif?: boolean
}
type PageUsersMap = Record<string, { add: PageUserRef[]; remove: PageUserRef[] }>

interface RoleSelectOption {
  value: string
  label: string
}

type ViewMode = 'role' | 'page'

const THEME_OPTIONS: { mode: ThemeMode; label: string; icon: string; hint: string }[] = [
  { mode: 'ALL', label: 'Semua', icon: 'bi-circle-half', hint: 'User bebas memilih tema terang / gelap' },
  { mode: 'LIGHT', label: 'Terang', icon: 'bi-sun', hint: 'Kunci ke mode terang' },
  { mode: 'DARK', label: 'Gelap', icon: 'bi-moon-stars', hint: 'Kunci ke mode gelap' },
]

export default function RolePageAccessTab({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void } = {}) {
  const isMobile = useIsMobile()
  const [roles, setRoles] = useState<string[]>([])
  const [users, setUsers] = useState<UserItem[]>([])
  const [selectedRole, setSelectedRole] = useState<string>('')
  const [pageIds, setPageIds] = useState<Set<string>>(new Set())
  const [flatGroups, setFlatGroups] = useState<Set<string>>(new Set())
  const [initial, setInitial] = useState<string>('') // serialized snapshot to detect changes
  const [initialPages, setInitialPages] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [loadedRole, setLoadedRole] = useState('')
  const [themeReady, setThemeReady] = useState(false)
  const [setupError, setSetupError] = useState('')
  const [saving, setSaving] = useState(false)
  const [pageSearch, setPageSearch] = useState('')
  const [roleSearch, setRoleSearch] = useState('')
  const [viewMode, setViewMode] = useState<ViewMode>('role')
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  // Mobile: langkah 1 daftar role, langkah 2 daftar halaman role terpilih.
  const [mobileStep, setMobileStep] = useState<'roles' | 'pages'>('roles')

  // Peta semua role → halaman (untuk jumlah di daftar role & mode "Per halaman").
  const [allRolePages, setAllRolePages] = useState<Record<string, string[]>>({})
  const [allFlatGroups, setAllFlatGroups] = useState<Record<string, string[]>>({})

  // Role Theme Mode Map (Role -> 'ALL' | 'LIGHT' | 'DARK')
  const [roleThemeMap, setRoleThemeMap] = useState<Record<string, ThemeMode>>({})
  const [initialRoleThemeMap, setInitialRoleThemeMap] = useState<Record<string, ThemeMode>>({})

  const [showSettings, setShowSettings] = useState(false)
  const [showBulkModal, setShowBulkModal] = useState(false)
  const [bulkTargetMode, setBulkTargetMode] = useState<ThemeMode>('ALL')
  const [bulkSelectedRoles, setBulkSelectedRoles] = useState<string[]>([])
  const [bulkSaving, setBulkSaving] = useState(false)

  // Akses per user: peta halaman → user tambahan / dikecualikan.
  const [pageUsers, setPageUsers] = useState<PageUsersMap>({})
  const [pageUsersState, setPageUsersState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [userEditPage, setUserEditPage] = useState<string | null>(null)
  const [draftAdd, setDraftAdd] = useState<string[]>([])
  const [draftRemove, setDraftRemove] = useState<string[]>([])
  const [savingUsers, setSavingUsers] = useState(false)

  const { registerModal } = useModalBlur()

  useEffect(() => {
    if (showBulkModal || showSettings || userEditPage) return registerModal()
  }, [showBulkModal, showSettings, userEditPage, registerModal])

  useEffect(() => {
    fetch('/api/admin/page-users')
      .then(r => r.json())
      .then(d => {
        if (!d?.ok || !d.map || typeof d.map !== 'object') throw new Error()
        setPageUsers(d.map)
        setPageUsersState('ready')
      })
      .catch(() => setPageUsersState('error'))
  }, [])

  // Shared menu structure + label overrides from "Susun Menu" (keeps both tabs in sync).
  const [groups, setGroups] = useState<MenuGroupDef[]>(MENU_GROUPS)
  const [labels, setLabels] = useState<Record<string, string>>({})

  useEffect(() => {
    fetch('/api/admin/roles')
      .then(r => r.json())
      .then(d => {
        if (!d?.ok || !Array.isArray(d.data)) throw new Error('Daftar role gagal dimuat')
        const names: string[] = (d.data || []).map((r: { name?: string }) => r.name || '').filter(Boolean)
        setRoles(names)
        if (!selectedRole && names.length) setSelectedRole(names.includes('GURU') ? 'GURU' : names[0])
        if (!names.length) { setSetupError('Belum ada role yang dapat diatur.'); setLoading(false) }
      })
      .catch(() => { setSetupError('Daftar role gagal dimuat. Muat ulang halaman.'); setLoading(false) })

    fetch('/api/admin/users')
      .then(r => r.json())
      .then(d => { if (!d?.ok || !Array.isArray(d.data)) throw new Error('Daftar pengguna gagal dimuat'); setUsers(d.data) })
      .catch(() => setSetupError('Daftar pengguna gagal dimuat. Muat ulang halaman.'))

    fetch('/api/menu-layout')
      .then(r => r.json())
      .then(d => {
        if (d?.ok && Array.isArray(d.layout)) setGroups(d.layout.length ? d.layout : MENU_GROUPS)
        if (d?.ok && d.labels && typeof d.labels === 'object') setLabels(d.labels)
      })
      .catch(() => {})

    // Peta semua role — hanya untuk ringkasan; kegagalan tidak mengunci penyimpanan.
    fetch('/api/admin/role-pages')
      .then(r => r.json())
      .then(d => {
        if (d?.ok && d.map && typeof d.map === 'object') setAllRolePages(d.map)
        if (d?.ok && d.flatMap && typeof d.flatMap === 'object') setAllFlatGroups(d.flatMap)
      })
      .catch(() => {})

    fetch('/api/admin/role-theme')
      .then(r => r.json())
      .then(d => {
        if (d?.ok && d.themeMap) {
          const map: Record<string, ThemeMode> = d.themeMap
          setRoleThemeMap(map)
          setInitialRoleThemeMap(map)
          setThemeReady(true)
        } else {
          setSetupError('Preferensi tema gagal dimuat. Muat ulang sebelum menyimpan.')
        }
      })
      .catch(() => setSetupError('Preferensi tema gagal dimuat. Muat ulang sebelum menyimpan.'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const [gagalMuatAkses, setGagalMuatAkses] = useState(false)

  useEffect(() => {
    if (!selectedRole) return
    const controller = new AbortController()
    let cancelled = false
    setLoading(true)
    setLoadedRole('')
    setPageIds(new Set())
    setFlatGroups(new Set())
    setGagalMuatAkses(false)
    fetch(`/api/admin/role-pages?role=${encodeURIComponent(selectedRole)}`, { signal: controller.signal })
      .then(r => r.json())
      .then(d => {
        if (cancelled) return
        if (!d?.ok || d.role !== selectedRole || !Array.isArray(d.pageIds) || !Array.isArray(d.flatGroups)) throw new Error(d?.error || 'Gagal memuat akses halaman role')
        const p = new Set<string>(d.pageIds || []), f = new Set<string>(d.flatGroups || [])
        setPageIds(p)
        setFlatGroups(f)
        setInitial(snapshot(p, f))
        setInitialPages(new Set(p))
        setLoadedRole(selectedRole)
      })
      .catch(() => { if (!cancelled) setGagalMuatAkses(true) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true; controller.abort() }
  }, [selectedRole])

  // Effective display name = custom override (Susun Menu) || built-in default || id.
  const effectiveLabel = (id: string) => labels[id] ?? PAGE_LABELS[id] ?? id

  const userCountByRole = useMemo(() => {
    const map: Record<string, number> = {}
    users.forEach(u => (u.roles || []).forEach((r: string) => { map[r] = (map[r] || 0) + 1 }))
    return map
  }, [users])

  const isThemeDirty = useMemo(() => {
    if (!selectedRole) return false
    const roleUpper = selectedRole.toUpperCase()
    if (ADMIN_ROLES.has(roleUpper)) return false
    const currentMode = roleThemeMap[roleUpper] || 'LIGHT'
    const initialMode = initialRoleThemeMap[roleUpper] || 'LIGHT'
    return currentMode !== initialMode
  }, [selectedRole, roleThemeMap, initialRoleThemeMap])

  const dirty = useMemo(
    () => loadedRole === selectedRole && !!selectedRole && (snapshot(pageIds, flatGroups) !== initial || isThemeDirty),
    [pageIds, flatGroups, initial, isThemeDirty, loadedRole, selectedRole]
  )
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange])

  // Jumlah perubahan yang terlihat di bilah simpan.
  const changedPages = useMemo(() => {
    const out = new Set<string>()
    pageIds.forEach(p => { if (!initialPages.has(p)) out.add(p) })
    initialPages.forEach(p => { if (!pageIds.has(p)) out.add(p) })
    return out
  }, [pageIds, initialPages])
  const initialFlat = useMemo(() => {
    try { return new Set<string>((JSON.parse(initial || '{}').f as string[]) || []) } catch { return new Set<string>() }
  }, [initial])
  const flatChangeCount = useMemo(() => {
    let n = 0
    flatGroups.forEach(g => { if (!initialFlat.has(g)) n++ })
    initialFlat.forEach(g => { if (!flatGroups.has(g)) n++ })
    return n
  }, [flatGroups, initialFlat])
  const changeCount = changedPages.size + flatChangeCount + (isThemeDirty ? 1 : 0)

  const discard = () => {
    try {
      const s = JSON.parse(initial || '{}') as { p?: string[]; f?: string[] }
      setPageIds(new Set(s.p || []))
      setFlatGroups(new Set(s.f || []))
    } catch { /* snapshot selalu JSON valid */ }
    setRoleThemeMap(prev => ({ ...prev, [selectedRole.toUpperCase()]: initialRoleThemeMap[selectedRole.toUpperCase()] || 'LIGHT' }))
  }

  const changeRole = async (role: string) => {
    if (saving || bulkSaving) return
    if (role === selectedRole) { setMobileStep('pages'); return }
    if (dirty) {
      const answer = await Swal.fire({ title: 'Beralih role?', text: 'Perubahan pada role ini belum disimpan dan akan dibatalkan.', icon: 'warning', showCancelButton: true, confirmButtonText: 'Beralih', cancelButtonText: 'Tetap di sini' })
      if (!answer.isConfirmed) return
      setRoleThemeMap(prev => ({ ...prev, [selectedRole]: initialRoleThemeMap[selectedRole] || 'LIGHT' }))
    }
    setSelectedRole(role)
    setMobileStep('pages')
    setViewMode('role')
  }

  const backToRoles = async () => {
    if (dirty) {
      const answer = await Swal.fire({ title: 'Kembali ke daftar role?', text: 'Perubahan pada role ini belum disimpan dan akan dibatalkan.', icon: 'warning', showCancelButton: true, confirmButtonText: 'Batalkan perubahan', cancelButtonText: 'Tetap di sini' })
      if (!answer.isConfirmed) return
      discard()
    }
    setMobileStep('roles')
  }

  const roleLacksAccess = (pageId: string) =>
    !!selectedRole && !ADMIN_ROLES.has(selectedRole.toUpperCase()) && !canAccessPage([selectedRole], pageId)

  const warnCount = useMemo(
    () => [...pageIds].filter(p => !ADMIN_ROLES.has(selectedRole.toUpperCase()) && !canAccessPage([selectedRole], p)).length,
    [pageIds, selectedRole]
  )

  const editable = !loading && !saving && !bulkSaving && loadedRole === selectedRole && !gagalMuatAkses

  const togglePage = (id: string) => {
    if (!editable) return
    setPageIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  const toggleGroup = (groupPages: string[], allOn: boolean) => {
    if (!editable) return
    setPageIds(prev => {
      const next = new Set(prev)
      groupPages.forEach(p => { if (allOn) next.delete(p); else next.add(p) })
      return next
    })
  }

  const toggleFlat = (groupKey: string) => {
    if (!editable) return
    setFlatGroups(prev => {
      const next = new Set(prev)
      if (next.has(groupKey)) next.delete(groupKey); else next.add(groupKey)
      return next
    })
  }

  const toggleCollapsed = (key: string) => setCollapsed(prev => {
    const next = new Set(prev)
    if (next.has(key)) next.delete(key); else next.add(key)
    return next
  })

  const setModeForRole = (role: string, mode: ThemeMode) => {
    if (!themeReady || !editable) return
    const roleUpper = role.toUpperCase()
    if (ADMIN_ROLES.has(roleUpper)) return
    setRoleThemeMap(prev => ({ ...prev, [roleUpper]: mode }))
  }

  // Salin halaman (dan Grup/Rata) dari role lain — belum tersimpan sampai Simpan ditekan.
  const copyFromRole = async () => {
    if (!editable) return
    const sumber = roles.filter(r => r !== selectedRole)
    if (!sumber.length) return
    const inputOptions: Record<string, string> = {}
    sumber.forEach(r => { inputOptions[r] = `${formatRoleDisplay(r)} (${(allRolePages[r.toUpperCase()] || []).length} halaman)` })
    const { value, isConfirmed } = await Swal.fire({
      title: 'Salin akses dari role',
      text: `Halaman role ${formatRoleDisplay(selectedRole)} akan diganti dengan milik role yang dipilih. Belum tersimpan sampai Anda menekan Simpan.`,
      input: 'select',
      inputOptions,
      inputPlaceholder: 'Pilih role sumber',
      showCancelButton: true,
      confirmButtonText: 'Salin',
      cancelButtonText: 'Batal',
      inputValidator: v => (v ? null : 'Pilih role sumber lebih dulu'),
    })
    if (!isConfirmed || !value) return
    const key = String(value).toUpperCase()
    setPageIds(new Set(allRolePages[key] || []))
    setFlatGroups(new Set(allFlatGroups[key] || []))
  }

  const save = async () => {
    if (!selectedRole || loading || saving || bulkSaving || loadedRole !== selectedRole || !themeReady || setupError) return
    if (gagalMuatAkses) {
      Swal.fire('Tidak bisa menyimpan', 'Akses halaman role ini gagal dimuat. Muat ulang halaman lebih dulu.', 'warning')
      return
    }
    setSaving(true)
    try {
      const response = await fetch('/api/admin/role-pages', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: selectedRole, pageIds: [...pageIds], flatGroups: [...flatGroups], ...(isThemeDirty ? { themeMode: roleThemeMap[selectedRole] || 'LIGHT' } : {}) }),
      })
      const resPages = await response.json()
      if (!response.ok || !resPages.ok) throw new Error(resPages.error || 'Gagal menyimpan akses halaman')

      setInitial(snapshot(pageIds, flatGroups))
      setInitialPages(new Set(pageIds))
      setInitialRoleThemeMap({ ...roleThemeMap })
      const key = selectedRole.toUpperCase()
      setAllRolePages(prev => ({ ...prev, [key]: [...pageIds] }))
      setAllFlatGroups(prev => ({ ...prev, [key]: [...flatGroups] }))
      Swal.fire({
        icon: 'success',
        title: 'Tersimpan',
        text: `Akses halaman role ${formatRoleDisplay(selectedRole)} tersimpan.`,
        timer: 2000,
        showConfirmButton: false
      })
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : 'Gagal menyimpan data'
      Swal.fire('Error', errMsg, 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleApplyBulkTheme = async () => {
    if (!themeReady || saving || bulkSaving) return
    if (isThemeDirty && !(await Swal.fire({ title: 'Terapkan tema massal?', text: 'Perubahan tema yang belum disimpan akan diganti dengan pengaturan massal.', icon: 'warning', showCancelButton: true, confirmButtonText: 'Terapkan', cancelButtonText: 'Batal' })).isConfirmed) return
    if (bulkSelectedRoles.length === 0) {
      Swal.fire('Peringatan', 'Pilih minimal satu role.', 'warning')
      return
    }

    setBulkSaving(true)
    try {
      const res = await fetch('/api/admin/role-theme', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roles: bulkSelectedRoles, mode: bulkTargetMode }),
      })
      const d = await res.json()
      if (!d.ok) throw new Error(d.error || 'Gagal menerapkan mode tema massal')

      const updatedMap: Record<string, ThemeMode> = d.themeMap || {}
      setRoleThemeMap(updatedMap)
      setInitialRoleThemeMap(updatedMap)
      setShowBulkModal(false)
      setBulkSelectedRoles([])

      const modeTitle = bulkTargetMode === 'ALL' ? 'Semua Mode' : bulkTargetMode === 'DARK' ? 'Mode Gelap' : 'Mode Terang'
      Swal.fire({ icon: 'success', title: 'Berhasil', text: `Mode "${modeTitle}" diterapkan ke ${bulkSelectedRoles.length} role.`, timer: 2000, showConfirmButton: false })
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : 'Gagal menerapkan preferensi tema'
      Swal.fire('Error', errMsg, 'error')
    } finally {
      setBulkSaving(false)
    }
  }

  /* ── Akses per user ── */

  const userRoles = (u: UserItem) =>
    (Array.isArray(u.roles) && u.roles.length ? u.roles : String(u.role || '').split(/[,|]/)).map(r => r.trim().toUpperCase()).filter(Boolean)

  // Semua user yang diketahui (daftar pengguna + yang sudah tersimpan di override).
  const userIndex = useMemo(() => {
    const map = new Map<string, { nama: string; sub: string; isAdmin: boolean }>()
    users.forEach(u => {
      if (u.id === undefined || u.id === null || u.id === '') return
      const roles = userRoles(u)
      const ident = u.nip ? `NIP: ${u.nip}` : u.nisn ? `NISN: ${u.nisn}` : u.username || ''
      map.set(String(u.id), {
        nama: u.nama_lengkap || u.nama || u.username || `User #${u.id}`,
        sub: [ident, roles.map(formatRoleDisplay).join(', ')].filter(Boolean).join(' · '),
        isAdmin: roles.some(r => ADMIN_ROLES.has(r)),
      })
    })
    Object.values(pageUsers).forEach(e => [...e.add, ...e.remove].forEach(u => {
      if (map.has(u.id)) return
      const roles = String(u.role || '').split(/[,|]/).map(r => r.trim().toUpperCase()).filter(Boolean)
      map.set(u.id, {
        nama: u.nama || `User #${u.id}`,
        sub: [u.nip, u.aktif === false ? 'nonaktif' : ''].filter(Boolean).join(' · '),
        isAdmin: roles.some(r => ADMIN_ROLES.has(r)),
      })
    }))
    return map
  }, [users, pageUsers])

  const userOptions: Option[] = useMemo(
    () => [...userIndex.entries()].map(([value, u]) => ({ value, label: u.nama, subLabel: u.sub })).sort((a, b) => a.label.localeCompare(b.label, 'id')),
    [userIndex]
  )
  // Admin tidak bisa dikecualikan (ditolak backend juga).
  const revokeOptions = useMemo(() => userOptions.filter(o => !userIndex.get(String(o.value))?.isAdmin), [userOptions, userIndex])

  const userName = (id: string) => userIndex.get(id)?.nama || `User #${id}`

  const openUserEditor = (pageId: string) => {
    if (pageUsersState !== 'ready') {
      Swal.fire('Belum siap', 'Daftar akses per user gagal dimuat. Muat ulang halaman lebih dulu.', 'warning')
      return
    }
    const entry = pageUsers[pageId]
    setDraftAdd((entry?.add || []).map(u => u.id))
    setDraftRemove((entry?.remove || []).map(u => u.id))
    setUserEditPage(pageId)
  }

  const closeUserEditor = () => { if (!savingUsers) setUserEditPage(null) }

  const pickUsers = (value: string | number | (string | number)[], revoke: boolean) => {
    const ids = [...new Set((Array.isArray(value) ? value : [value]).map(String).filter(Boolean))]
    if (revoke) {
      setDraftRemove(ids)
      setDraftAdd(prev => prev.filter(id => !ids.includes(id)))
    } else {
      setDraftAdd(ids)
      setDraftRemove(prev => prev.filter(id => !ids.includes(id)))
    }
  }

  const userDraftDirty = useMemo(() => {
    if (!userEditPage) return false
    const entry = pageUsers[userEditPage]
    const same = (a: string[], b: string[]) => a.length === b.length && a.every(x => b.includes(x))
    return !same(draftAdd, (entry?.add || []).map(u => u.id)) || !same(draftRemove, (entry?.remove || []).map(u => u.id))
  }, [userEditPage, pageUsers, draftAdd, draftRemove])

  const saveUserAccess = async () => {
    if (!userEditPage || savingUsers) return
    const pageId = userEditPage
    setSavingUsers(true)
    try {
      const res = await fetch('/api/admin/page-users', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pageId, userIds: draftAdd, revokedUserIds: draftRemove }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok || !d?.ok) throw new Error(d?.error || 'Gagal menyimpan akses per user')
      const ref = (id: string): PageUserRef => ({ id, nama: userName(id) })
      setPageUsers(prev => {
        const next = { ...prev }
        if (draftAdd.length || draftRemove.length) next[pageId] = { add: draftAdd.map(ref), remove: draftRemove.map(ref) }
        else delete next[pageId]
        return next
      })
      setUserEditPage(null)
      Swal.fire({ icon: 'success', title: 'Tersimpan', text: `Akses per user untuk ${effectiveLabel(pageId)} tersimpan.`, timer: 2000, showConfirmButton: false })
    } catch (e: unknown) {
      Swal.fire('Error', e instanceof Error ? e.message : 'Gagal menyimpan akses per user', 'error')
    } finally {
      setSavingUsers(false)
    }
  }

  /** Tombol kecil "+N / −N user" di setiap baris halaman. */
  const userAccessButton = (p: string) => {
    const entry = pageUsers[p]
    const addN = entry?.add.length || 0
    const removeN = entry?.remove.length || 0
    const label = effectiveLabel(p)
    return (
      <button
        type="button"
        className={`rpa__userBtn ${addN || removeN ? 'hasUsers' : ''}`}
        onClick={e => { e.preventDefault(); e.stopPropagation(); openUserEditor(p) }}
        disabled={pageUsersState !== 'ready'}
        title={addN || removeN ? `${addN} user diberi akses, ${removeN} dikecualikan — klik untuk mengatur` : 'Atur akses untuk user tertentu'}
        aria-label={`Atur akses per user untuk ${label}`}
      >
        <i className="bi bi-person-plus"></i>
        {addN > 0 && <span className="rpa__userN rpa__userN--add">+{addN}</span>}
        {removeN > 0 && <span className="rpa__userN rpa__userN--remove">−{removeN}</span>}
      </button>
    )
  }

  const totalPages = new Set(groups.flatMap(group => group.pages)).size

  const nonAdminRoleOptions: RoleSelectOption[] = useMemo(() => roles
    .filter(r => !ADMIN_ROLES.has(r.toUpperCase()))
    .map(r => ({ value: r, label: `${formatRoleDisplay(r)} (${userCountByRole[r] || 0} user)` })),
  [roles, userCountByRole])

  const currentRoleUpper = selectedRole.toUpperCase()
  const currentRoleIsAdmin = ADMIN_ROLES.has(currentRoleUpper)
  const currentRoleMode: ThemeMode = currentRoleIsAdmin ? 'ALL' : (roleThemeMap[currentRoleUpper] || 'LIGHT')

  const filteredRoles = useMemo(() => {
    const q = roleSearch.toLowerCase().trim()
    if (!q) return roles
    return roles.filter(r => r.toLowerCase().includes(q) || formatRoleDisplay(r).toLowerCase().includes(q))
  }, [roles, roleSearch])

  const pageCountFor = (role: string) =>
    role === selectedRole && loadedRole === selectedRole ? pageIds.size : (allRolePages[role.toUpperCase()] || []).length

  // Kelompok halaman setelah pencarian + filter chip.
  const filteredGroups = useMemo(() => {
    const q = pageSearch.toLowerCase().trim()
    return groups
      .map(g => {
        const groupMatches = !!q && g.label.toLowerCase().includes(q)
        let pages = g.pages
        if (q && !groupMatches) pages = pages.filter(p => effectiveLabel(p).toLowerCase().includes(q) || p.toLowerCase().includes(q))
        if (!pages.length) return null
        return { ...g, pages }
      })
      .filter(Boolean) as MenuGroupDef[]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, pageSearch, labels])

  // Mode "Per halaman": role yang membuka tiap halaman (pakai state terkini untuk role terpilih).
  const rolesByPage = useMemo(() => {
    const map: Record<string, string[]> = {}
    roles.forEach(r => {
      const list = r === selectedRole && loadedRole === selectedRole ? [...pageIds] : (allRolePages[r.toUpperCase()] || [])
      list.forEach(p => { (map[p] ||= []).push(r) })
    })
    return map
  }, [roles, allRolePages, selectedRole, loadedRole, pageIds])

  const customSelectStyles: StylesConfig<RoleSelectOption, true> = {
    control: (base, state) => ({
      ...base,
      minHeight: '38px',
      borderRadius: '8px',
      borderColor: state.isFocused ? 'var(--n-primary, #3083FF)' : 'var(--n-border, #cbd5e1)',
      backgroundColor: 'var(--n-card, #ffffff)',
      boxShadow: state.isFocused ? '0 0 0 3px rgba(48, 131, 255, 0.15)' : 'none',
      fontSize: '0.84rem',
    }),
    valueContainer: base => ({ ...base, maxHeight: '160px', overflowY: 'auto', padding: '2px 8px' }),
    option: (base, state) => ({
      ...base,
      fontSize: '0.82rem',
      backgroundColor: state.isFocused ? 'rgba(48, 131, 255, 0.1)' : 'transparent',
      color: 'var(--n-ink, #0f172a)',
      cursor: 'pointer'
    }),
    menu: base => ({ ...base, borderRadius: '10px', backgroundColor: 'var(--n-card, #ffffff)', border: '1px solid var(--n-border, #e2e8f0)', zIndex: 9999 }),
    menuPortal: base => ({ ...base, zIndex: 9999 }),
  }

  /* ─────────────────────────── Bagian-bagian tampilan ─────────────────────────── */

  const roleList = (
    <div className="rpa__rail">
      <div className="rpa__search rpa__search--rail">
        <i className="bi bi-search"></i>
        <input value={roleSearch} onChange={e => setRoleSearch(e.target.value)} placeholder="Cari role" aria-label="Cari role" />
      </div>
      <div className="rpa__roleList" role="listbox" aria-label="Daftar role">
        {filteredRoles.map(r => {
          const active = r === selectedRole
          return (
            <button
              key={r}
              type="button"
              role="option"
              aria-selected={active}
              className={`rpa__roleItem ${active && !(isMobile && mobileStep === 'roles') ? 'isActive' : ''}`}
              onClick={() => void changeRole(r)}
            >
              <span className="rpa__roleText">
                <span className="rpa__roleName">
                  {formatRoleDisplay(r)}
                  {active && dirty && <span className="rpa__dot" title="Ada perubahan belum tersimpan"></span>}
                </span>
                <span className="rpa__roleMeta">{userCountByRole[r] || 0} user · {pageCountFor(r)} halaman</span>
              </span>
              {isMobile && <i className="bi bi-chevron-right rpa__chev"></i>}
            </button>
          )
        })}
        {filteredRoles.length === 0 && <div className="rpa__muted rpa__pad">Tidak ada role yang cocok.</div>}
      </div>
    </div>
  )

  const pagePanel = (
    <div className="rpa__panel">
      <div className="rpa__panelHead">
        {isMobile && (
          <button type="button" className="rpa__iconBtn" onClick={() => void backToRoles()} aria-label="Kembali ke daftar role">
            <i className="bi bi-arrow-left"></i>
          </button>
        )}
        <div className="rpa__titleBlock">
          <div className="rpa__title">{selectedRole ? formatRoleDisplay(selectedRole) : 'Pilih role'}</div>
          <div className="rpa__muted">
            {pageIds.size} dari {totalPages} halaman aktif{warnCount > 0 ? ` · ${warnCount} terbatas` : ''}
          </div>
        </div>
        <div className="rpa__headActions">
          <button type="button" className="rpa__ghostBtn" onClick={() => void copyFromRole()} disabled={!editable} title="Salin akses dari role lain">
            <i className="bi bi-copy"></i><span>Salin dari role</span>
          </button>
          <button type="button" className="rpa__ghostBtn" onClick={() => setShowSettings(true)} disabled={!editable || !themeReady} title="Tema dan tampilan sidebar">
            <i className="bi bi-gear"></i><span>Tema dan sidebar</span>
          </button>
        </div>
      </div>

      <div className="rpa__tools">
        <div className="rpa__search">
          <i className="bi bi-search"></i>
          <input value={pageSearch} onChange={e => setPageSearch(e.target.value)} placeholder="Cari halaman" aria-label="Cari halaman" />
          {pageSearch && (
            <button type="button" className="rpa__clear" onClick={() => setPageSearch('')} aria-label="Bersihkan pencarian"><i className="bi bi-x-circle-fill"></i></button>
          )}
        </div>
      </div>

      {gagalMuatAkses && !loading && (
        <div className="rpa__alert">
          <i className="bi bi-exclamation-triangle-fill"></i>
          <span>Akses halaman role ini gagal dimuat. Penyimpanan dinonaktifkan untuk mencegah terhapusnya menu tersimpan. Muat ulang halaman untuk mencoba lagi.</span>
        </div>
      )}

      {loading ? (
        <div className="rpa__loading"><Spinner variant="buble" /></div>
      ) : gagalMuatAkses ? null : filteredGroups.length === 0 ? (
        <div className="rpa__empty"><i className="bi bi-search"></i><span>Tidak ada halaman yang cocok.</span></div>
      ) : (
        <div className="rpa__list">
          {filteredGroups.map(group => {
            const fullGroup = groups.find(g => g.key === group.key)?.pages || group.pages
            const onCount = fullGroup.filter(p => pageIds.has(p)).length
            const allOn = group.pages.every(p => pageIds.has(p))
            const someOn = group.pages.some(p => pageIds.has(p))
            const isCollapsed = collapsed.has(group.key) && !pageSearch
            return (
              <section key={group.key} className="rpa__group">
                <div className="rpa__groupHead">
                  <button type="button" className="rpa__groupToggle" onClick={() => toggleCollapsed(group.key)} aria-expanded={!isCollapsed}>
                    <RiArrowDropDownFill size={22} aria-hidden="true" className={`rpa__caret ${isCollapsed ? 'isCollapsed' : ''}`} />
                    <i className={`fa-solid ${group.icon} rpa__groupIcon`}></i>
                    <span className="rpa__groupName">{group.label}</span>
                    <span className="rpa__count">{onCount}/{fullGroup.length}</span>
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={allOn ? 'true' : someOn ? 'mixed' : 'false'}
                    aria-label={`${allOn ? 'Matikan' : 'Aktifkan'} semua halaman ${group.label}`}
                    className={`rpa__switch ${allOn ? 'isOn' : someOn ? 'isPart' : ''}`}
                    onClick={() => toggleGroup(group.pages, allOn)}
                    disabled={!editable}
                  ></button>
                </div>
                {!isCollapsed && group.pages.map(p => {
                  const on = pageIds.has(p)
                  const lacks = on && roleLacksAccess(p)
                  const changed = changedPages.has(p)
                  return (
                    <label key={p} className={`rpa__row ${on ? '' : 'isOff'}`} title={`ID: ${p}`}>
                      <span className="rpa__rowLabel">{effectiveLabel(p)}</span>
                      {changed && <span className="rpa__tag rpa__tag--changed">diubah</span>}
                      {lacks && (
                        <span className="rpa__tag rpa__tag--warn" title="Halaman muncul di menu, tapi role ini belum memiliki hak akses fungsional di halaman tersebut.">
                          <i className="bi bi-exclamation-triangle"></i><span className="rpa__tagText">belum ada hak fungsi</span>
                        </span>
                      )}
                      {userAccessButton(p)}
                      <input type="checkbox" className="rpa__srOnly" checked={on} disabled={!editable} onChange={() => togglePage(p)} />
                      <span className={`rpa__switch ${on ? 'isOn' : ''}`} aria-hidden="true"></span>
                    </label>
                  )
                })}
              </section>
            )
          })}
        </div>
      )}

      <div className={`rpa__saveBar ${dirty ? 'isDirty' : ''}`}>
        <span className="rpa__saveText">
          {dirty ? `${changeCount} perubahan pada role ${formatRoleDisplay(selectedRole)}` : 'Semua perubahan tersimpan'}
        </span>
        {dirty && <button type="button" className="rpa__linkBtn" onClick={discard} disabled={saving}>Batalkan</button>}
        <Button
          variant="primary"
          icon="save"
          onClick={save}
          disabled={!dirty || saving || bulkSaving || loading || !themeReady || !!setupError || loadedRole !== selectedRole || gagalMuatAkses}
          isLoading={saving}
        >
          Simpan
        </Button>
      </div>
    </div>
  )

  const byPagePanel = (
    <div className="rpa__panel">
      <div className="rpa__panelHead">
        <div className="rpa__titleBlock">
          <div className="rpa__title">Per halaman</div>
          <div className="rpa__muted">Role dan user yang membuka setiap halaman. Ketuk nama role untuk mengubah aksesnya, atau tombol <i className="bi bi-person-plus"></i> untuk memilih user tertentu.</div>
        </div>
      </div>
      <div className="rpa__tools">
        <div className="rpa__search">
          <i className="bi bi-search"></i>
          <input value={pageSearch} onChange={e => setPageSearch(e.target.value)} placeholder="Cari halaman" aria-label="Cari halaman" />
        </div>
      </div>
      <div className="rpa__list">
        {filteredGroups.map(group => (
          <section key={group.key} className="rpa__group">
            <div className="rpa__groupHead rpa__groupHead--static">
              <span className="rpa__groupToggle">
                <i className={`fa-solid ${group.icon} rpa__groupIcon`}></i>
                <span className="rpa__groupName">{group.label}</span>
              </span>
            </div>
            {group.pages.map(p => {
              const holders = (rolesByPage[p] || []).filter(r => !ADMIN_ROLES.has(r.toUpperCase()))
              const extra = pageUsers[p]
              return (
                <div key={p} className="rpa__row rpa__row--page">
                  <span className="rpa__rowLabel">{effectiveLabel(p)}</span>
                  <span className="rpa__holders">
                    {holders.length === 0 && !extra?.add.length
                      ? <span className="rpa__muted">hanya Admin</span>
                      : holders.map(r => (
                        <button key={r} type="button" className="rpa__roleChip" onClick={() => void changeRole(r)}>{formatRoleDisplay(r)}</button>
                      ))}
                    {extra?.add.map(u => (
                      <span key={`a${u.id}`} className="rpa__userChip rpa__userChip--add" title="Diberi akses per user">
                        <i className="bi bi-person-check"></i>{userName(u.id)}
                      </span>
                    ))}
                    {extra?.remove.map(u => (
                      <span key={`r${u.id}`} className="rpa__userChip rpa__userChip--remove" title="Dikecualikan — tidak bisa membuka halaman ini walau rolenya mengizinkan">
                        <i className="bi bi-person-slash"></i>{userName(u.id)}
                      </span>
                    ))}
                    {userAccessButton(p)}
                  </span>
                </div>
              )
            })}
          </section>
        ))}
        {filteredGroups.length === 0 && <div className="rpa__empty"><i className="bi bi-search"></i><span>Tidak ada halaman yang cocok.</span></div>}
      </div>
    </div>
  )

  const viewSwitch = (
    <div className="rpa__seg" role="group" aria-label="Cara melihat">
      <button type="button" className={viewMode === 'role' ? 'isOn' : ''} aria-pressed={viewMode === 'role'} onClick={() => setViewMode('role')}>
        <i className="bi bi-person-badge"></i> Per role
      </button>
      <button type="button" className={viewMode === 'page' ? 'isOn' : ''} aria-pressed={viewMode === 'page'} onClick={() => setViewMode('page')}>
        <i className="bi bi-window-stack"></i> Per halaman
      </button>
    </div>
  )

  return (
    <div className="rpa">
      {setupError && <div role="alert" className="rpa__alert">{setupError}</div>}

      {(!isMobile || mobileStep === 'roles') && viewSwitch}

      {viewMode === 'page' ? (
        byPagePanel
      ) : isMobile ? (
        mobileStep === 'roles' ? <div className="rpa__card">{roleList}</div> : <div className="rpa__card">{pagePanel}</div>
      ) : (
        <div className="rpa__card rpa__split">
          {roleList}
          {pagePanel}
        </div>
      )}

      {/* ── MODAL TEMA DAN SIDEBAR (role terpilih) ── */}
      {showSettings && (
        <Modal size="md" onClose={() => setShowSettings(false)} labelledBy="rpa-settings-title">
          <ModalHeader id="rpa-settings-title" variant="default" title={`Tema dan sidebar — ${formatRoleDisplay(selectedRole)}`} onClose={() => setShowSettings(false)} />
          <ModalBody>
            <div className="rpa__set">
              <div className="rpa__setHead">
                <span className="rpa__setTitle">Mode tema</span>
                <button type="button" className="rpa__linkBtn" onClick={() => { setShowSettings(false); setShowBulkModal(true) }}>
                  Atur banyak role sekaligus
                </button>
              </div>
              {currentRoleIsAdmin ? (
                <p className="rpa__muted"><i className="bi bi-shield-check"></i> Admin selalu bebas memilih mode.</p>
              ) : (
                <div className="rpa__seg rpa__seg--full" role="radiogroup" aria-label="Mode tema">
                  {THEME_OPTIONS.map(o => (
                    <button key={o.mode} type="button" role="radio" aria-checked={currentRoleMode === o.mode} className={currentRoleMode === o.mode ? 'isOn' : ''} title={o.hint} onClick={() => setModeForRole(selectedRole, o.mode)}>
                      <i className={`bi ${o.icon}`}></i> {o.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="rpa__setHead rpa__setHead--gap">
                <span className="rpa__setTitle">Tampilan kelompok di sidebar</span>
              </div>
              <p className="rpa__muted">Rata: halaman kelompok tampil langsung tanpa folder.</p>
              <div className="rpa__setList">
                {groups.filter(g => g.pages.some(p => pageIds.has(p))).map(g => {
                  const isFlat = flatGroups.has(g.key)
                  return (
                    <div key={g.key} className="rpa__setRow">
                      <span className="rpa__rowLabel"><i className={`fa-solid ${g.icon} rpa__groupIcon`}></i> {g.label}</span>
                      <div className="rpa__seg rpa__seg--sm" role="radiogroup" aria-label={`Tampilan ${g.label}`}>
                        <button type="button" role="radio" aria-checked={!isFlat} className={!isFlat ? 'isOn' : ''} onClick={() => { if (isFlat) toggleFlat(g.key) }}><i className="bi bi-folder2"></i> Grup</button>
                        <button type="button" role="radio" aria-checked={isFlat} className={isFlat ? 'isOn' : ''} onClick={() => { if (!isFlat) toggleFlat(g.key) }}><i className="bi bi-list"></i> Rata</button>
                      </div>
                    </div>
                  )
                })}
                {!groups.some(g => g.pages.some(p => pageIds.has(p))) && <p className="rpa__muted">Belum ada halaman aktif.</p>}
              </div>
              <p className="rpa__muted rpa__setNote">Perubahan di sini ikut tersimpan saat Anda menekan Simpan.</p>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="primary" onClick={() => setShowSettings(false)}>Selesai</Button>
          </ModalFooter>
        </Modal>
      )}

      {/* ── MODAL AKSES PER USER (satu halaman) ── */}
      {userEditPage && (
        <Modal size="md" onClose={closeUserEditor} labelledBy="rpa-users-title">
          <ModalHeader id="rpa-users-title" variant="default" title={`Akses per user — ${effectiveLabel(userEditPage)}`} onClose={closeUserEditor} />
          <ModalBody>
            <div className="rpa__set">
              <p className="rpa__muted rpa__setNote">
                Berlaku untuk user tertentu tanpa mengubah rolenya.
                {(() => {
                  const r = (rolesByPage[userEditPage] || []).filter(x => !ADMIN_ROLES.has(x.toUpperCase()))
                  return r.length ? ` Saat ini halaman ini dibuka oleh role: ${r.map(formatRoleDisplay).join(', ')}.` : ' Saat ini belum ada role (selain Admin) yang membuka halaman ini.'
                })()}
              </p>

              <div className="rpa__setHead rpa__setHead--gap">
                <span className="rpa__setTitle"><i className="bi bi-person-check"></i> Beri akses ke user</span>
              </div>
              {draftAdd.length > 0 && (
                <div className="rpa__chips">
                  {draftAdd.map(id => (
                    <span key={id} className="rpa__userChip rpa__userChip--add">
                      {userName(id)}
                      <button type="button" aria-label={`Hapus ${userName(id)}`} disabled={savingUsers} onClick={() => setDraftAdd(prev => prev.filter(x => x !== id))}><i className="bi bi-x"></i></button>
                    </span>
                  ))}
                </div>
              )}
              <SearchableSelect options={userOptions} value={draftAdd} onChange={v => pickUsers(v, false)} placeholder="Cari nama, NIP, atau NISN…" itemLabel="pengguna" multiple showQuickActions={false} disabled={savingUsers} />

              <div className="rpa__setHead rpa__setHead--gap">
                <span className="rpa__setTitle rpa__setTitle--danger"><i className="bi bi-person-slash"></i> Kecualikan user — mengalahkan izin role</span>
              </div>
              {draftRemove.length > 0 && (
                <div className="rpa__chips">
                  {draftRemove.map(id => (
                    <span key={id} className="rpa__userChip rpa__userChip--remove">
                      {userName(id)}
                      <button type="button" aria-label={`Hapus pengecualian ${userName(id)}`} disabled={savingUsers} onClick={() => setDraftRemove(prev => prev.filter(x => x !== id))}><i className="bi bi-x"></i></button>
                    </span>
                  ))}
                </div>
              )}
              <SearchableSelect options={revokeOptions} value={draftRemove} onChange={v => pickUsers(v, true)} placeholder="Cari user yang dikecualikan…" itemLabel="pengguna" multiple showQuickActions={false} disabled={savingUsers} />
              <p className="rpa__muted rpa__setNote">Admin tidak dapat dikecualikan. Langsung tersimpan saat Anda menekan Simpan, terpisah dari perubahan role.</p>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="cancel" onClick={closeUserEditor} disabled={savingUsers}>Batal</Button>
            <Button variant="primary" icon="save" onClick={saveUserAccess} disabled={!userDraftDirty || savingUsers} isLoading={savingUsers}>
              Simpan
            </Button>
          </ModalFooter>
        </Modal>
      )}

      {/* ── MODAL ATUR TEMA MASSAL ── */}
      {showBulkModal && (
        <Modal size="md" onClose={() => setShowBulkModal(false)} labelledBy="bulk-theme-modal-title">
          <ModalHeader id="bulk-theme-modal-title" variant="default" title="Atur tema banyak role" onClose={() => setShowBulkModal(false)} />
          <ModalBody>
            <div className="rpa__set">
              <span className="rpa__setTitle">1. Mode tema</span>
              <div className="rpa__seg rpa__seg--full" role="radiogroup" aria-label="Mode tema massal">
                {THEME_OPTIONS.map(o => (
                  <button key={o.mode} type="button" role="radio" aria-checked={bulkTargetMode === o.mode} className={bulkTargetMode === o.mode ? 'isOn' : ''} onClick={() => setBulkTargetMode(o.mode)}>
                    <i className={`bi ${o.icon}`}></i> {o.label}
                  </button>
                ))}
              </div>
              <div className="rpa__setHead rpa__setHead--gap">
                <span className="rpa__setTitle">2. Terapkan ke role</span>
                <span>
                  <button type="button" className="rpa__linkBtn" onClick={() => setBulkSelectedRoles(nonAdminRoleOptions.map(o => o.value))}>Pilih semua ({nonAdminRoleOptions.length})</button>
                  {' · '}
                  <button type="button" className="rpa__linkBtn" onClick={() => setBulkSelectedRoles([])}>Kosongkan</button>
                </span>
              </div>
              <Select<RoleSelectOption, true>
                isMulti
                value={nonAdminRoleOptions.filter(o => bulkSelectedRoles.includes(o.value))}
                onChange={(selected: MultiValue<RoleSelectOption>) => setBulkSelectedRoles((selected || []).map(s => s.value))}
                options={nonAdminRoleOptions}
                placeholder="Ketik atau pilih role..."
                closeMenuOnSelect={false}
                styles={customSelectStyles}
                menuPortalTarget={typeof document !== 'undefined' ? document.body : undefined}
              />
              <p className="rpa__muted rpa__setNote">Langsung tersimpan saat Anda menekan Terapkan.</p>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="cancel" onClick={() => setShowBulkModal(false)}>Batal</Button>
            <Button
              variant="primary"
              icon="check-circle-fill"
              onClick={handleApplyBulkTheme}
              disabled={bulkSelectedRoles.length === 0 || bulkSaving || !themeReady || saving}
              isLoading={bulkSaving}
            >
              Terapkan ke {bulkSelectedRoles.length} role
            </Button>
          </ModalFooter>
        </Modal>
      )}

      <style jsx global>{`
        .rpa { display: flex; flex-direction: column; gap: 10px; }
        .rpa__card {
          background: var(--n-card, #fff);
          border: 1px solid var(--n-border, #e2e8f0);
          border-radius: 14px;
          overflow: hidden;
        }
        .rpa__split { display: grid; grid-template-columns: 240px minmax(0, 1fr); min-height: 520px; }
        .rpa__muted { color: var(--n-muted, #64748b); font-size: 0.78rem; }
        .rpa__pad { padding: 12px; }
        .rpa__srOnly { position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none; }

        /* Segmented control (Per role / Per halaman, tema, Grup/Rata) */
        .rpa__seg {
          display: inline-flex; align-self: flex-start;
          border: 1px solid var(--n-border, #e2e8f0); border-radius: 10px;
          background: var(--n-card, #fff); padding: 2px; gap: 2px;
        }
        .rpa__seg button {
          border: 0; background: transparent; color: var(--n-muted, #64748b);
          font: inherit; font-size: 0.8rem; padding: 5px 12px; border-radius: 8px;
          cursor: pointer; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap;
        }
        .rpa__seg button.isOn { background: var(--n-soft, #e8f1ff); color: var(--n-primary, #1d6bf3); font-weight: 600; }
        .rpa__seg--full { display: flex; align-self: stretch; }
        .rpa__seg--full button { flex: 1; justify-content: center; padding: 8px; }
        .rpa__seg--sm button { padding: 3px 9px; font-size: 0.74rem; }

        /* Rel daftar role */
        .rpa__rail { border-right: 1px solid var(--n-border, #e2e8f0); display: flex; flex-direction: column; min-width: 0; }
        .rpa__roleList { overflow-y: auto; max-height: 640px; }
        .rpa__roleItem {
          width: 100%; display: flex; align-items: center; gap: 8px; text-align: left;
          padding: 9px 14px; border: 0; border-left: 3px solid transparent; border-top: 1px solid var(--n-border, #eef2f7);
          background: transparent; color: var(--n-ink, #0f172a); font: inherit; cursor: pointer;
        }
        .rpa__roleItem:hover { background: var(--n-soft, #f1f6ff); }
        .rpa__roleItem.isActive { background: var(--n-soft, #e8f1ff); border-left-color: var(--n-primary, #1d6bf3); }
        .rpa__roleItem.isActive .rpa__roleName { color: var(--n-primary, #1d6bf3); }
        .rpa__roleText { flex: 1; min-width: 0; display: flex; flex-direction: column; }
        .rpa__roleName { font-size: 0.84rem; font-weight: 600; display: inline-flex; align-items: center; gap: 6px; }
        .rpa__roleMeta { font-size: 0.72rem; color: var(--n-muted, #64748b); }
        .rpa__dot { width: 7px; height: 7px; border-radius: 50%; background: #f59e0b; flex-shrink: 0; }
        .rpa__chev { color: var(--n-muted, #94a3b8); }

        /* Pencarian */
        .rpa__search {
          display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0;
          border: 1px solid var(--n-border, #e2e8f0); border-radius: 9px; padding: 0 10px; height: 34px;
          background: var(--n-card, #fff); color: var(--n-muted, #64748b);
        }
        .rpa__search:focus-within { border-color: var(--n-primary, #1d6bf3); box-shadow: 0 0 0 3px rgba(48,131,255,.12); }
        .rpa__search input { border: 0; outline: 0; background: transparent; flex: 1; min-width: 0; font: inherit; font-size: 0.82rem; color: var(--n-ink, #0f172a); }
        .rpa__search--rail { margin: 10px; flex: 0 0 auto; }
        .rpa__clear { border: 0; background: transparent; color: var(--n-muted, #94a3b8); cursor: pointer; padding: 0; }

        /* Panel halaman */
        .rpa__panel { display: flex; flex-direction: column; min-width: 0; }
        .rpa__panelHead { display: flex; align-items: center; gap: 10px; padding: 12px 14px 8px; flex-wrap: wrap; }
        .rpa__titleBlock { flex: 1; min-width: 160px; }
        .rpa__title { font-size: 1rem; font-weight: 700; color: var(--n-ink, #0f172a); }
        .rpa__headActions { display: flex; gap: 6px; }
        .rpa__ghostBtn, .rpa__iconBtn {
          display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: 0.78rem;
          border: 1px solid var(--n-border, #e2e8f0); border-radius: 9px; background: var(--n-card, #fff);
          color: var(--n-ink, #334155); padding: 6px 10px; cursor: pointer;
        }
        .rpa__ghostBtn:hover:not(:disabled), .rpa__iconBtn:hover { border-color: var(--n-primary, #1d6bf3); color: var(--n-primary, #1d6bf3); }
        .rpa__ghostBtn:disabled { opacity: .5; cursor: not-allowed; }
        .rpa__iconBtn { padding: 6px 9px; }
        .rpa__tools { display: flex; gap: 8px; align-items: center; padding: 0 14px 10px; flex-wrap: wrap; }

        .rpa__list { flex: 1; border-top: 1px solid var(--n-border, #e2e8f0); }
        .rpa__group + .rpa__group { border-top: 1px solid var(--n-border, #e2e8f0); }
        .rpa__groupHead {
          display: flex; align-items: center; gap: 8px; padding: 0 14px 0 6px;
          background: var(--n-bg, #f8fafc); position: sticky; top: 0; z-index: 1;
        }
        .rpa__groupHead--static { padding: 8px 14px; }
        .rpa__groupToggle {
          flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; border: 0; background: transparent;
          font: inherit; text-align: left; padding: 9px 8px; cursor: pointer; color: var(--n-ink, #0f172a);
        }
        .rpa__groupHead--static .rpa__groupToggle { padding: 0; cursor: default; }
        .rpa__caret { color: var(--n-muted, #64748b); flex-shrink: 0; margin: -2px -4px; transition: transform .15s; }
        .rpa__caret.isCollapsed { transform: rotate(-90deg); }
        .rpa__groupIcon { color: var(--n-primary, #1d6bf3); font-size: 0.8rem; width: 16px; text-align: center; }
        .rpa__groupName { font-size: 0.82rem; font-weight: 700; }
        .rpa__count { font-size: 0.72rem; color: var(--n-muted, #64748b); margin-left: auto; }

        .rpa__row {
          display: flex; align-items: center; gap: 8px; padding: 8px 14px 8px 46px; cursor: pointer;
          border-top: 1px solid var(--n-border, #f1f5f9); font-size: 0.83rem; color: var(--n-ink, #0f172a); position: relative;
        }
        .rpa__row:hover { background: var(--n-soft, #f6f9ff); }
        .rpa__row.isOff .rpa__rowLabel { color: var(--n-muted, #64748b); }
        .rpa__row--page { cursor: default; padding-left: 14px; flex-wrap: wrap; }
        .rpa__rowLabel { flex: 1; min-width: 0; }
        .rpa__tag { font-size: 0.68rem; border-radius: 999px; padding: 1px 8px; white-space: nowrap; display: inline-flex; align-items: center; gap: 4px; }
        .rpa__tag--changed { background: var(--n-soft, #e8f1ff); color: var(--n-primary, #1d6bf3); }
        .rpa__tag--warn { background: rgba(245, 158, 11, .14); color: #b45309; }

        /* Sakelar */
        .rpa__switch {
          width: 34px; height: 19px; border-radius: 999px; background: var(--n-border, #cbd5e1);
          position: relative; flex-shrink: 0; border: 0; padding: 0; cursor: pointer; transition: background .15s;
        }
        .rpa__switch::after {
          content: ''; position: absolute; top: 2px; left: 2px; width: 15px; height: 15px; border-radius: 50%;
          background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.2); transition: left .15s;
        }
        .rpa__switch.isOn { background: var(--n-primary, #1d6bf3); }
        .rpa__switch.isOn::after { left: 17px; }
        .rpa__switch.isPart { background: rgba(48, 131, 255, .45); }
        .rpa__switch.isPart::after { left: 9.5px; }
        .rpa__switch:disabled { opacity: .5; cursor: not-allowed; }
        .rpa__row input:focus-visible + .rpa__switch { box-shadow: 0 0 0 3px rgba(48,131,255,.3); }

        .rpa__holders { display: flex; flex-wrap: wrap; gap: 4px; justify-content: flex-end; }
        .rpa__roleChip {
          border: 0; background: var(--n-soft, #e8f1ff); color: var(--n-primary, #1d6bf3);
          border-radius: 999px; padding: 2px 9px; font: inherit; font-size: 0.72rem; cursor: pointer;
        }
        .rpa__roleChip:hover { text-decoration: underline; }

        /* Akses per user */
        .rpa__userBtn {
          display: inline-flex; align-items: center; gap: 3px; flex-shrink: 0;
          border: 1px solid transparent; background: transparent; color: var(--n-muted, #94a3b8);
          border-radius: 999px; padding: 1px 7px; font: inherit; font-size: 0.72rem; cursor: pointer;
        }
        .rpa__userBtn:hover:not(:disabled) { border-color: var(--n-primary, #1d6bf3); color: var(--n-primary, #1d6bf3); }
        .rpa__userBtn.hasUsers { border-color: var(--n-border, #e2e8f0); color: var(--n-ink, #334155); }
        .rpa__userBtn:disabled { opacity: .4; cursor: not-allowed; }
        .rpa__userN { font-weight: 700; }
        .rpa__userN--add { color: #047857; }
        .rpa__userN--remove { color: #b91c1c; }
        .rpa__chips { display: flex; flex-wrap: wrap; gap: 4px; }
        .rpa__userChip {
          display: inline-flex; align-items: center; gap: 4px; border-radius: 999px; padding: 2px 9px;
          font-size: 0.72rem; white-space: nowrap;
        }
        .rpa__userChip--add { background: rgba(16, 185, 129, .12); color: #047857; }
        .rpa__userChip--remove { background: rgba(239, 68, 68, .1); color: #b91c1c; text-decoration: line-through; }
        .rpa__chips .rpa__userChip--remove { text-decoration: none; }
        .rpa__userChip button { border: 0; background: transparent; color: inherit; padding: 0; cursor: pointer; line-height: 1; }
        .rpa__setTitle--danger { color: #b91c1c; }

        /* Bilah simpan */
        .rpa__saveBar {
          position: sticky; bottom: 0; z-index: 2; display: flex; align-items: center; gap: 12px;
          padding: 9px 14px; border-top: 1px solid var(--n-border, #e2e8f0); background: var(--n-card, #fff);
        }
        .rpa__saveBar.isDirty { background: var(--n-soft, #e8f1ff); }
        .rpa__saveText { flex: 1; font-size: 0.8rem; color: var(--n-muted, #64748b); }
        .rpa__saveBar.isDirty .rpa__saveText { color: var(--n-primary, #1d6bf3); font-weight: 600; }
        .rpa__linkBtn { border: 0; background: transparent; color: var(--n-primary, #1d6bf3); font: inherit; font-size: 0.8rem; cursor: pointer; padding: 0; }
        .rpa__linkBtn:hover { text-decoration: underline; }

        .rpa__alert {
          display: flex; gap: 8px; align-items: flex-start; margin: 0 14px 10px; padding: 9px 12px; border-radius: 10px;
          background: rgba(239, 68, 68, .08); color: #b91c1c; font-size: 0.8rem;
        }
        .rpa > .rpa__alert { margin: 0; }
        .rpa__loading, .rpa__empty { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 48px 16px; color: var(--n-muted, #64748b); font-size: 0.84rem; border-top: 1px solid var(--n-border, #e2e8f0); }

        /* Modal pengaturan */
        .rpa__set { display: flex; flex-direction: column; gap: 8px; }
        .rpa__setHead { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
        .rpa__setHead--gap { margin-top: 10px; }
        .rpa__setTitle { font-size: 0.84rem; font-weight: 700; color: var(--n-ink, #0f172a); }
        .rpa__setList { border: 1px solid var(--n-border, #e2e8f0); border-radius: 10px; overflow: hidden; }
        .rpa__setRow { display: flex; align-items: center; gap: 8px; padding: 7px 10px; font-size: 0.82rem; color: var(--n-ink, #0f172a); }
        .rpa__setRow + .rpa__setRow { border-top: 1px solid var(--n-border, #f1f5f9); }
        .rpa__setList > .rpa__muted { padding: 10px; margin: 0; }
        .rpa__setNote { margin: 4px 0 0; }

        @media (max-width: 1023.98px) {
          .rpa__rail { border-right: 0; }
          .rpa__roleList { max-height: none; }
          .rpa__roleItem { padding: 12px 14px; }
          .rpa__panelHead { padding: 10px 12px 8px; }
          .rpa__headActions .rpa__ghostBtn span { display: none; }
          .rpa__ghostBtn { padding: 7px 10px; }
          .rpa__tools { padding: 0 12px 10px; }
          .rpa__row { padding: 11px 12px 11px 40px; }
          .rpa__row--page { padding-left: 12px; }
          .rpa__holders { justify-content: flex-start; width: 100%; }
          .rpa__tagText { display: none; }
          .rpa__saveBar { padding: 10px 12px; bottom: calc(var(--app-bottomnav-h, 62px) + env(safe-area-inset-bottom)); }
          .rpa__seg { align-self: stretch; }
          .rpa__seg button { flex: 1; justify-content: center; }
        }
      `}</style>
    </div>
  )
}
