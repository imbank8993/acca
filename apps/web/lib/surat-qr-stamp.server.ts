/**
 * Bubuhkan gambar QR verifikasi surat ke halaman PDF (pdf-lib, sisi server).
 * Dipakai /api/surat/sign-pdf untuk setiap halaman yang dipilih pengguna.
 */
import { PDFImage, PDFPage, degrees } from 'pdf-lib';
import type { QrPagePlacement } from '@/lib/surat-qr-pages';

/**
 * Gambar QR di satu halaman. Koordinat `placement` adalah point visual
 * (kiri-atas halaman sebagaimana tampil, sudah termasuk CropBox & rotasi —
 * sama dengan viewport pdf.js skala 1); di sini dipetakan ke koordinat fisik
 * PDF (kiri-bawah CropBox, sebelum rotasi halaman).
 */
export function drawQrOnPage(page: PDFPage, qrImage: PDFImage, placement: QrPagePlacement) {
    const cropBox = page.getCropBox();
    const cropX = cropBox.x || 0;
    const cropY = cropBox.y || 0;
    const cropW = cropBox.width;
    const cropH = cropBox.height;
    const rotation = (((page.getRotation().angle || 0) % 360) + 360) % 360;

    // Halaman yang diputar 90/270 derajat tampil dengan lebar & tinggi tertukar.
    const sideways = rotation === 90 || rotation === 270;
    const visualPageW = sideways ? cropH : cropW;
    const visualPageH = sideways ? cropW : cropH;

    // Skala dari ukuran halaman yang dilihat klien ke ukuran halaman di server
    // (ground truth). Klien mengirim point visual, jadi nilainya ≈ 1.
    const scaleX = visualPageW / placement.pageWidth;
    const scaleY = visualPageH / placement.pageHeight;

    const vW = Math.min(placement.width * scaleX, visualPageW);
    const vH = Math.min(placement.height * scaleY, visualPageH);
    // Jaga QR tetap di dalam halaman.
    const vX = Math.max(0, Math.min(placement.x * scaleX, visualPageW - vW));
    const vY = Math.max(0, Math.min(placement.y * scaleY, visualPageH - vH));

    // Pemetaan kotak visual ke koordinat fisik PDF & rotasi gambar.
    // Viewer memutar halaman SEARAH jarum jam sebesar /Rotate, sedangkan
    // pdf-lib memutar gambar BERLAWANAN jarum jam terhadap jangkarnya (pojok
    // kiri-bawah gambar). Jangkar = pojok kiri-bawah kotak visual (vX, vY + vH).
    let drawX: number;
    let drawY: number;
    let imgRotation: number;
    switch (rotation) {
        case 90:
            // Visual kiri-atas = fisik kiri-bawah: px = vy, py = vx.
            drawX = cropX + vY + vH;
            drawY = cropY + vX;
            imgRotation = 90;
            break;
        case 180:
            // Visual kiri-atas = fisik kanan-bawah: px = W - vx, py = vy.
            drawX = cropX + cropW - vX;
            drawY = cropY + vY + vH;
            imgRotation = 180;
            break;
        case 270:
            // Visual kiri-atas = fisik kanan-atas: px = W - vy, py = H - vx.
            drawX = cropX + cropW - vY - vH;
            drawY = cropY + cropH - vX;
            imgRotation = 270;
            break;
        default:
            drawX = cropX + vX;
            drawY = cropY + cropH - vY - vH;
            imgRotation = 0;
            break;
    }

    page.drawImage(qrImage, {
        x: drawX,
        y: drawY,
        width: vW,
        height: vH,
        rotate: degrees(imgRotation),
    });
}
