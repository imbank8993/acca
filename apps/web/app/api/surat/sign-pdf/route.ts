import { NextRequest, NextResponse } from 'next/server';
import { PDFDocument } from 'pdf-lib';
import { extractRequestToken } from '@/lib/app-jwt';
import { nestFetchAsUser } from '@/lib/nest-api';
import { getApiUser } from '@/lib/api-auth';
import { createAccaQrPng } from '@/lib/qr/acca-qr.server';
import { POST as handleUpload } from '@/app/api/upload/route';
import { getPublicOrigin } from '@/lib/public-url';
import { suratFileName } from '@acca/shared/surat-document.cjs';
import { normalizePlacements, type QrPagePlacement } from '@/lib/surat-qr-pages';
import { drawQrOnPage } from '@/lib/surat-qr-stamp.server';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
    try {
        const apiUser = await getApiUser(req);
        if (!apiUser) {
            return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
        }
        const authenticatedUserId = apiUser.authId;

        const formData = await req.formData();
        const file = formData.get('file') as File;
        const rawJson = formData.get('data') as string;

        if (!file || !rawJson) {
            return NextResponse.json({ ok: false, error: 'File dan data konfigurasi wajib dikirim.' }, { status: 400 });
        }

        // Check file type
        const ext = file.name.split('.').pop()?.toLowerCase();
        const isWord = ['doc', 'docx'].includes(ext || '');
        const isPdf = ext === 'pdf';

        if (!isPdf && !isWord) {
            return NextResponse.json({ ok: false, error: 'Hanya file PDF dan Word (.doc/.docx) yang diizinkan.' }, { status: 400 });
        }

        const config = JSON.parse(rawJson);
        const { suratData } = config; // metadata for db (nomor, perkara, etc)
        if (!suratData || typeof suratData !== 'object') {
            return NextResponse.json({ ok: false, error: 'Metadata surat wajib dikirim.' }, { status: 400 });
        }

        // Penempatan QR: `placements` (banyak halaman) atau `placement` lama (satu halaman).
        let placements: QrPagePlacement[];
        try {
            placements = normalizePlacements(config);
        } catch (e: any) {
            return NextResponse.json({ ok: false, error: e.message || 'Informasi posisi penempatan QR tidak valid.' }, { status: 400 });
        }

        // ─── STEP 1: KONVERSI WORD KE PDF JIKA PERLU ───
        let processedPdfBuffer: Uint8Array;

        if (isWord) {
            console.log('[Sign-PDF] Converting Word document to PDF...');
            try {
                const mammoth = await import('mammoth');

                // Convert DOCX to HTML using mammoth
                const docxBuffer = Buffer.from(await file.arrayBuffer());
                const result = await mammoth.convertToHtml({ buffer: docxBuffer });
                const htmlContent = result.value;
                const messages = result.messages;

                if (messages && messages.length > 0) {
                    console.log('[Sign-PDF] Mammoth conversion messages:', messages.map((m: any) => m.message).join('; '));
                }

                // Parse HTML content for jsPDF
                // Strip HTML tags but preserve structure
                let textContent = htmlContent
                    .replace(/<br\s*\/?>/gi, '\n')
                    .replace(/<\/p>/gi, '\n\n')
                    .replace(/<h[1][^>]*>/gi, '\n<<BOLD>>')
                    .replace(/<h[2][^>]*>/gi, '\n<<BOLD>>')
                    .replace(/<h[3][^>]*>/gi, '\n<<BOLD>>')
                    .replace(/<h[4-6][^>]*>/gi, '\n<<BOLD>>')
                    .replace(/<\/h[1-6]>/gi, '<</BOLD>>\n')
                    .replace(/<li[^>]*>/gi, '\n- ')
                    .replace(/<\/li>/gi, '')
                    .replace(/<[^>]+>/g, '')
                    .replace(/&nbsp;/g, ' ')
                    .replace(/&amp;/g, '&')
                    .replace(/&lt;/g, '<')
                    .replace(/&gt;/g, '>')
                    .replace(/<\/BOLD>>/g, '</BOLD>')
                    .replace(/<<BOLD>>/g, '<BOLD>')
                    .replace(/<BOLD>/g, '')
                    .replace(/<\/BOLD>/g, '')
                    .trim();

                // Split into lines
                const lines = textContent.split(/\n+/).map(l => l.trim()).filter(l => l.length > 0);

                // Use jsPDF to create PDF
                const { jsPDF } = await import('jspdf');
                const doc = new jsPDF({
                    orientation: 'portrait',
                    unit: 'mm',
                    format: 'a4'
                });

                const pageWidth = 210;
                const pageHeight = 297;
                const margin = 20;
                const lineHeight = 6;
                let y = margin;
                let pageNum = 1;

                doc.setFont('helvetica', 'normal');
                doc.setFontSize(11);

                for (const line of lines) {
                    // Check if we need a new page
                    if (y > pageHeight - margin - lineHeight) {
                        doc.addPage();
                        y = margin;
                        pageNum++;
                    }

                    // Bold check (simple — check if line starts with - for bullets)
                    if (line.startsWith('- ')) {
                        doc.setFont('helvetica', 'bold');
                        doc.setFontSize(10);
                        const bullet = '- ';
                        const text = line.substring(2);
                        const splitText = doc.splitTextToSize(text, pageWidth - 2 * margin);
                        doc.text(bullet, margin, y);
                        doc.text(splitText[0], margin + 5, y);
                        y += lineHeight * splitText.length;
                        doc.setFont('helvetica', 'normal');
                        doc.setFontSize(11);
                    } else {
                        doc.setFont('helvetica', 'normal');
                        doc.setFontSize(11);
                        const splitText = doc.splitTextToSize(line, pageWidth - 2 * margin);
                        for (const part of splitText) {
                            if (y > pageHeight - margin - lineHeight) {
                                doc.addPage();
                                y = margin;
                            }
                            doc.text(part, margin, y);
                            y += lineHeight;
                        }
                    }
                    y += 2; // extra spacing between paragraphs
                }

                processedPdfBuffer = new Uint8Array(doc.output('arraybuffer'));
                console.log('[Sign-PDF] Word converted to PDF via jsPDF, pages:', pageNum, 'size:', processedPdfBuffer.length);
            } catch (wordErr) {
                console.error('[Sign-PDF] Word conversion error:', wordErr);
                return NextResponse.json({ ok: false, error: 'Gagal mengonversi dokumen Word: ' + (wordErr instanceof Error ? wordErr.message : String(wordErr)) }, { status: 500 });
            }
        } else {
            // PDF — gunakan langsung
            const pdfBuffer = Buffer.from(await file.arrayBuffer());
            processedPdfBuffer = new Uint8Array(pdfBuffer);
        }

        // ─── STEP 2: MUAT PDF & CEK HALAMAN SEBELUM MENDAFTAR KE DATABASE ───
        // Dimuat lebih dulu supaya nomor halaman yang salah/berkas rusak tidak
        // meninggalkan baris surat berstatus DRAFT di database.
        console.log(`[Sign-PDF] Loading PDF to PDF-LIB...`);
        let pdfDoc: PDFDocument;
        try {
            pdfDoc = await PDFDocument.load(processedPdfBuffer);
        } catch (loadErr) {
            console.error('[Sign-PDF] PDF load error:', loadErr);
            return NextResponse.json({ ok: false, error: 'Dokumen PDF tidak dapat dibaca. Pastikan berkas tidak rusak atau terkunci sandi.' }, { status: 400 });
        }
        const pages = pdfDoc.getPages();
        const outOfRange = placements.filter(p => p.pageNum > pages.length).map(p => p.pageNum);
        if (outOfRange.length) {
            return NextResponse.json({ ok: false, error: `Halaman ${outOfRange.join(', ')} tidak ada — dokumen hanya ${pages.length} halaman.` }, { status: 400 });
        }

        // ─── AMBIL PROFIL SEKOLAH UNTUK TEMPAT TTD ───
        let kabupatenKota = 'Gowa';
        const token = extractRequestToken(req);
        try {
            const { status: profStatus, body: profBody } = await nestFetchAsUser('/profil-sekolah', token || '');
            if (profStatus === 200 && profBody?.data?.kabupaten_kota) {
                kabupatenKota = profBody.data.kabupaten_kota;
                console.log('[Sign-PDF] Kabupaten/Kota dari profil:', kabupatenKota);
            }
        } catch (profilErr) {
            console.warn('[Sign-PDF] Gagal ambil profil sekolah:', profilErr);
        }

        // ─── STEP 3: DAFTAR KE DATABASE ───
        const penandatanganId = suratData.penandatangan_id || suratData.pejabat_id || null;
        // Pilihan /surat/guru memakai ID master_guru (angka), sedangkan
        // penandatangan_id berelasi ke auth_users.id (UUID). Simpan ID guru
        // pada pejabat_id dan identitasnya pada kolom nama/NIP.
        const penandatanganAuthId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(penandatanganId || ''))
            ? String(penandatanganId) : null;
        const penandatanganNama = suratData.penandatangan_nama || suratData.pejabat_nama || '';
        const penandatanganJabatan = suratData.penandatangan_jabatan || suratData.pejabat_jabatan || '';
        const penandatanganNip = suratData.penandatangan_nip || suratData.pejabat_nip || '';

        let safeTanggalTtd = new Date().toISOString().split('T')[0];
        if (suratData.tanggal_ttd && !isNaN(Date.parse(suratData.tanggal_ttd))) {
            safeTanggalTtd = new Date(suratData.tanggal_ttd).toISOString().split('T')[0];
        }

        const dbPayload = {
            ...suratData,
            nomor_surat: String(suratData.nomor_surat || '').slice(0, 100),
            perkara: String(suratData.perkara || '').slice(0, 500),
            kepada: String(suratData.kepada || '').slice(0, 500),
            tempat_ttd: String(kabupatenKota || '').slice(0, 255),
            tanggal_ttd: `${safeTanggalTtd}T00:00:00.000Z`,
            created_by: authenticatedUserId,
            status: 'DRAFT',
            jenis_surat: String(suratData.jenis_surat || 'EXTERNAL').slice(0, 100),
            pejabat_id: penandatanganId == null ? null : String(penandatanganId),
            pejabat_nama: String(penandatanganNama || '').slice(0, 255),
            pejabat_jabatan: String(penandatanganJabatan || '').slice(0, 255),
            pejabat_nip: String(penandatanganNip || '').slice(0, 50),
            penandatangan_id: penandatanganAuthId,
            penandatangan_nama: String(penandatanganNama || '').slice(0, 255),
            penandatangan_jabatan: String(penandatanganJabatan || '').slice(0, 255),
            penandatangan_nip: String(penandatanganNip || '').slice(0, 50),
        };

        const { status: createStatus, body: createBody } = await nestFetchAsUser('/surat/items', token || '', {
            method: 'POST',
            body: JSON.stringify(dbPayload),
        });

        if ((createStatus !== 200 && createStatus !== 201) || !createBody?.data) {
            throw new Error('Gagal mendaftarkan metadata surat ke database: ' + (createBody?.message || createBody?.error));
        }

        const suratId = createBody.data.id;

        // Tentukan baseUrl server yang terpercaya, JANGAN percaya baseUrl mentah dari klien
        const cleanBaseUrl = getPublicOrigin();
        const verificationUrl = `${cleanBaseUrl}/surat/scan/${suratId}`;

        console.log(`[Sign-PDF] Database ID Created: ${suratId}`);
        console.log(`[Sign-PDF] Verification URL: ${verificationUrl}`);

        // ─── QR CODE + LOGO ACCA ───
        // 2.5cm × 300dpi ÷ 2.54 = 295px (standar QR Code dokumen resmi)
        const qrBytes = await createAccaQrPng(verificationUrl, { width: 295 });

        // ─── STEP 4: BUBUHKAN QR YANG SAMA DI SETIAP HALAMAN TERPILIH ───
        // Satu gambar di-embed sekali lalu dirujuk ulang per halaman, jadi
        // ukuran berkas tidak membengkak walau QR ditempel di banyak halaman.
        const qrImage = await pdfDoc.embedPng(qrBytes);
        for (const placement of placements) {
            drawQrOnPage(pages[placement.pageNum - 1], qrImage, placement);
        }
        console.log(`[Sign-PDF] QR dibubuhkan di halaman: ${placements.map(p => p.pageNum).join(', ')}`);

        // Export kembali menjadi Bytes
        const modifiedPdfBytes = await pdfDoc.save();
        const modifiedFileBlob = new Blob([modifiedPdfBytes as any], { type: 'application/pdf' });

        console.log(`[Sign-PDF] Save complete. Modified Size: ${modifiedPdfBytes.length} bytes`);

        // ─── STEP 5: UPLOAD HASIL MODIFIKASI KE STORAGE ───
        // Kita manfaatkan Endpoint /api/upload internal yang sudah memiliki routing storage adaptif (hosting/supabase/drive)
        const uploadFormData = new FormData();
        
        // Buat nama file unik
        const finalName = suratFileName(suratData.nomor_surat, suratData.perkara);
        
        uploadFormData.append('file', modifiedFileBlob, finalName);
        uploadFormData.append('folder', 'Surat Eksternal');

        const uploadApiUrl = new URL('/api/upload', req.url);
        console.log(`[Sign-PDF] Forwarding final bytes to: ${uploadApiUrl.toString()}`);

        // Forward session cookies and Authorization header so the internal API call bypasses auth middleware correctly
        const forwardHeaders: Record<string, string> = {};
        const cookieHeader = req.headers.get('cookie');
        if (cookieHeader) forwardHeaders['Cookie'] = cookieHeader;
        const authHeader = req.headers.get('authorization');
        if (authHeader) forwardHeaders['Authorization'] = authHeader;

        const uploadRes = await handleUpload(new NextRequest(uploadApiUrl, {
            method: 'POST',
            headers: forwardHeaders,
            body: uploadFormData,
        }));

        if (!uploadRes.ok) {
            const errTxt = await uploadRes.text();
            throw new Error('Proses upload file termodifikasi gagal di server: ' + errTxt);
        }

        const uploadJson = await uploadRes.json();
        
        if (!uploadJson.ok || !uploadJson.publicUrl) {
            throw new Error('Upload API mengembalikan sukses tapi link URL file kosong.');
        }

        const fileUrl = uploadJson.publicUrl;
        console.log(`[Sign-PDF] Successfully uploaded to: ${fileUrl}`);

        // ─── STEP 6: UPDATE DATABASE KEMBALI JADI FINAL ───
        const { status: updateStatus, body: updateBody } = await nestFetchAsUser(`/surat/items/${suratId}`, token || '', {
            method: 'PUT',
            body: JSON.stringify({
                status: 'FINAL',
                file_url: fileUrl
            })
        });

        if ((updateStatus !== 200 && updateStatus !== 201) || !updateBody?.ok) {
            console.error('[Sign-PDF] Finalization database error:', updateBody);
            throw new Error('PDF sudah diunggah, tetapi penyimpanan arsip surat dan Informasi gagal. Silakan coba kembali.');
        }

        return NextResponse.json({
            ok: true,
            suratId: suratId,
            fileUrl: fileUrl,
            informasiCategory: updateBody.informasiCategory || null,
            message: updateBody.informasiCategory
                ? `Dokumen berhasil ditandatangani dan tersedia di Informasi → ${updateBody.informasiCategory}.`
                : 'Dokumen berhasil ditandatangani.'
        });

    } catch (error: any) {
        console.error('[Sign-PDF] UNCAUGHT ERROR:', error);
        return NextResponse.json({
            ok: false,
            error: error.message || 'Terjadi kesalahan tak terduga di server.'
        }, { status: 500 });
    }
}

