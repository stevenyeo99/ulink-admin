// mergeToPdf's imageDpi (api-material-download, 2026-10-19): a console photo's page is sized so that the AI's rendering
// at CLAIM_RECOGNITION_RASTER_DPI gives back the photo's own pixels — no bigger image, no more AI tokens.
const sharp = require('sharp');
const { PDFDocument } = require('pdf-lib');
const { mergeToPdf, countPages } = require('../modules/console-upload/mergePdf');

it('sizes an image page for the given resolution; without one, one point per pixel as before', async () => {
  const jpg = await sharp({ create: { width: 1500, height: 2000, channels: 3, background: '#fff' } }).jpeg().toBuffer();
  const pageSize = async (options) => (await PDFDocument.load((await mergeToPdf([{ bytes: jpg, filename: 'p.jpg', contentType: 'image/jpeg' }], options)).pdf)).getPage(0).getSize();
  expect(await pageSize({ imageDpi: 100 })).toEqual({ width: 1080, height: 1440 }); // 1500 px at 100 dpi = 15 in = 1080 pt
  expect(await pageSize()).toEqual({ width: 1500, height: 2000 });
});

it('refuses a resolution that is not a positive number (a bad CLAIM_RECOGNITION_RASTER_DPI)', async () => {
  await expect(mergeToPdf([], { imageDpi: -100 })).rejects.toThrow('imageDpi must be a positive number');
});

it('counts the same pages as the merged PDF, without building it (folder method page count)', async () => {
  const twoPages = await PDFDocument.create();
  twoPages.addPage();
  twoPages.addPage();
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).png().toBuffer();
  const files = [
    { bytes: Buffer.from(await twoPages.save()), filename: 'form.pdf', contentType: 'application/pdf' },
    { bytes: png, filename: 'voucher.png', contentType: 'image/png' },
    { bytes: Buffer.from('note'), filename: 'note.txt', contentType: 'text/plain' },
  ];
  expect(await countPages(files)).toBe(3);
  expect((await mergeToPdf(files)).pageCount).toBe(3);
});
