BEGIN;

-- Migration: tambah pilihan "Laporan" pada dropdown Jenis Surat (halaman Surat).
-- Date: 2026-12-11
-- Sumber dropdown: GET /surat/dropdown/jenis-surat → baris master_dropdown dengan
-- kolom jenis_surat terisi, diurutkan menurut `urutan`. Kode diturunkan otomatis
-- (huruf besar, spasi → "_"), jadi kode yang tersimpan di surat.jenis_surat = 'LAPORAN'.
-- Jenis surat TIDAK memengaruhi penomoran (penomoran hanya memakai Kode 1/2/3).
-- Idempoten: aman dijalankan ulang; ditaruh paling akhir daftar.

INSERT INTO public.master_dropdown (jenis_surat, urutan, aktif)
SELECT 'Laporan',
       COALESCE((SELECT MAX(urutan) FROM public.master_dropdown WHERE jenis_surat IS NOT NULL), 0) + 1,
       TRUE
WHERE NOT EXISTS (
    SELECT 1 FROM public.master_dropdown WHERE lower(trim(jenis_surat)) = 'laporan'
);

COMMIT;

-- Cek hasil:
-- SELECT id, jenis_surat, urutan FROM public.master_dropdown
-- WHERE jenis_surat IS NOT NULL ORDER BY urutan;
