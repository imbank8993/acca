/**
 * Penempatan QR verifikasi surat di BANYAK halaman.
 *
 * Dipakai bersama oleh halaman Tanda Tangani Surat (klien) dan
 * /api/surat/sign-pdf (server), supaya aturan halaman dan bentuk data
 * penempatannya tidak menyimpang di dua tempat.
 *
 * Satuan koordinat: PDF point "visual" — titik (0,0) di kiri-atas halaman
 * sebagaimana tampil di layar (sudah memperhitungkan CropBox & rotasi,
 * sama dengan viewport pdf.js pada skala 1).
 */

/** Ukuran QR bawaan: 2 cm (2 / 2.54 × 72 pt). */
export const QR_DEFAULT_SIZE_PT = 56.7;
/** Batas ukuran QR yang boleh dipilih pengguna, dalam cm. */
export const QR_MIN_CM = 1.5;
export const QR_MAX_CM = 5;

export const cmToPt = (cm: number) => (cm / 2.54) * 72;
export const ptToCm = (pt: number) => (pt / 72) * 2.54;

/** Satu QR di satu halaman, dalam point visual. */
export interface QrPagePlacement {
    pageNum: number;  // 1-based
    x: number;
    y: number;
    width: number;
    height: number;
    /** Ukuran visual halaman (point) saat posisi ditentukan — penyebut skala. */
    pageWidth: number;
    pageHeight: number;
}

/**
 * Urai teks halaman seperti "1-3, 5, 8-" menjadi daftar halaman unik terurut.
 * "8-" berarti halaman 8 sampai akhir. Melempar Error berbahasa Indonesia
 * bila formatnya salah atau di luar jumlah halaman.
 */
export function parsePageRange(input: string, maxPage: number): number[] {
    const text = String(input || '').trim();
    if (!text) throw new Error('Isi daftar halaman, mis. 1-3, 5');
    const pages = new Set<number>();
    for (const rawPart of text.split(/[,;]+/)) {
        const part = rawPart.trim();
        if (!part) continue;
        const m = /^(\d+)\s*(?:-\s*(\d*))?$/.exec(part);
        if (!m) throw new Error(`Format halaman "${part}" tidak dikenali. Contoh: 1-3, 5`);
        const start = parseInt(m[1], 10);
        const hasDash = part.includes('-');
        const end = hasDash ? (m[2] ? parseInt(m[2], 10) : maxPage) : start;
        if (start < 1 || end < start) throw new Error(`Rentang "${part}" tidak valid.`);
        if (end > maxPage) throw new Error(`Halaman ${end} melebihi jumlah halaman dokumen (${maxPage}).`);
        for (let p = start; p <= end; p++) pages.add(p);
    }
    if (pages.size === 0) throw new Error('Tidak ada halaman yang dipilih.');
    return Array.from(pages).sort((a, b) => a - b);
}

/** Ringkas daftar halaman jadi teks, mis. [1,2,3,5] → "1-3, 5". */
export function formatPageList(pages: number[]): string {
    const sorted = Array.from(new Set(pages)).sort((a, b) => a - b);
    const parts: string[] = [];
    for (let i = 0; i < sorted.length; i++) {
        const start = sorted[i];
        while (i + 1 < sorted.length && sorted[i + 1] === sorted[i] + 1) i++;
        parts.push(start === sorted[i] ? `${start}` : `${start}-${sorted[i]}`);
    }
    return parts.join(', ');
}

const isPosNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isNonNegNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/**
 * Validasi payload penempatan dari klien. Menerima format baru
 * (`placements: [...]`) maupun format lama satu halaman (`placement: {...}`).
 * Satu halaman hanya boleh punya satu QR; entri ganda ditolak.
 */
export function normalizePlacements(config: { placements?: unknown; placement?: unknown }): QrPagePlacement[] {
    const raw: unknown[] = Array.isArray(config?.placements)
        ? config.placements
        : (config?.placement ? [config.placement] : []);
    if (raw.length === 0) throw new Error('Tentukan posisi QR minimal pada satu halaman.');
    if (raw.length > 1000) throw new Error('Jumlah halaman ber-QR terlalu banyak.');

    const seen = new Set<number>();
    return raw.map((item: any, i) => {
        const pageNum = Number(item?.pageNum);
        if (!Number.isInteger(pageNum) || pageNum < 1) throw new Error(`Nomor halaman QR ke-${i + 1} tidak valid.`);
        if (seen.has(pageNum)) throw new Error(`Halaman ${pageNum} dikirim lebih dari sekali.`);
        seen.add(pageNum);
        const { x, y, width, height, pageWidth, pageHeight } = item || {};
        if (!isNonNegNum(x) || !isNonNegNum(y) || !isPosNum(width) || !isPosNum(height) || !isPosNum(pageWidth) || !isPosNum(pageHeight)) {
            throw new Error(`Informasi posisi QR pada halaman ${pageNum} tidak valid.`);
        }
        return { pageNum, x, y, width, height, pageWidth, pageHeight };
    }).sort((a, b) => a.pageNum - b.pageNum);
}
