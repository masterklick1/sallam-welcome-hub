import { describe, expect, it } from "vitest";
import { extractDocxText, extractPdfText, extractScannedPdfText } from "./bot-knowledge-extract";

function storedDocx(xml: string): Uint8Array {
  const name = new TextEncoder().encode("word/document.xml");
  const data = new TextEncoder().encode(xml);
  const localSize = 30 + name.length + data.length;
  const centralSize = 46 + name.length;
  const output = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(output.buffer);
  let offset = 0;
  view.setUint32(offset, 0x04034b50, true);
  view.setUint16(offset + 4, 20, true);
  view.setUint32(offset + 18, data.length, true);
  view.setUint32(offset + 22, data.length, true);
  view.setUint16(offset + 26, name.length, true);
  output.set(name, offset + 30);
  output.set(data, offset + 30 + name.length);
  offset = localSize;
  view.setUint32(offset, 0x02014b50, true);
  view.setUint16(offset + 4, 20, true);
  view.setUint16(offset + 6, 20, true);
  view.setUint32(offset + 20, data.length, true);
  view.setUint32(offset + 24, data.length, true);
  view.setUint16(offset + 28, name.length, true);
  view.setUint32(offset + 42, 0, true);
  output.set(name, offset + 46);
  offset += centralSize;
  view.setUint32(offset, 0x06054b50, true);
  view.setUint16(offset + 8, 1, true);
  view.setUint16(offset + 10, 1, true);
  view.setUint32(offset + 12, centralSize, true);
  view.setUint32(offset + 16, localSize, true);
  return output;
}

describe("extractDocxText", () => {
  it("extracts paragraphs, tabs, and XML entities from a DOCX document", async () => {
    const bytes = storedDocx(
      '<?xml version="1.0"?><w:document xmlns:w="x"><w:body><w:p><w:r><w:t>Hello &amp; welcome</w:t></w:r></w:p><w:p><w:r><w:t>SALLAM</w:t><w:tab/><w:t>Bot</w:t></w:r></w:p></w:body></w:document>',
    );
    await expect(extractDocxText(bytes)).resolves.toBe("Hello & welcome\n\nSALLAM\tBot");
  });

  it("rejects malformed and non-DOCX archives", async () => {
    await expect(extractDocxText(new Uint8Array([1, 2, 3]))).rejects.toThrow();
  });
});

describe("extractPdfText", () => {
  it("rejects non-PDF content before invoking the PDF parser", async () => {
    await expect(extractPdfText(new TextEncoder().encode("not a pdf file"))).rejects.toThrow("not a valid PDF");
  });

  it("rejects files outside the configured size limit", async () => {
    await expect(extractPdfText(new Uint8Array(1024 * 1024 + 1))).rejects.toThrow("size is outside");
  });
});

describe("extractScannedPdfText", () => {
  it("uses the Workers AI converter and preserves multilingual Unicode text", async () => {
    const converter = {
      toMarkdown: async () => [{
        format: "markdown",
        data: "Тоҷикистон — салом\\nРусский текст\\nEnglish text\\nالعربية\\n中文",
      }],
    };
    await expect(extractScannedPdfText(new Uint8Array([1, 2, 3]), converter))
      .resolves.toContain("Тоҷикистон — салом");
    await expect(extractScannedPdfText(new Uint8Array([1, 2, 3]), converter))
      .resolves.toContain("العربية");
  });

  it("reports OCR as unavailable when the AI converter is not configured", async () => {
    await expect(extractScannedPdfText(new Uint8Array([1, 2, 3])))
      .rejects.toThrow("OCR is not configured");
  });

  it("rejects OCR conversion errors and empty output", async () => {
    await expect(extractScannedPdfText(new Uint8Array([1]), {
      toMarkdown: async () => ({ format: "error", error: "conversion failed" }),
    })).rejects.toThrow("conversion failed");
    await expect(extractScannedPdfText(new Uint8Array([1]), {
      toMarkdown: async () => ({ format: "markdown", data: " " }),
    })).rejects.toThrow("could not recognize");
  });
});
