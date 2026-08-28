import { spawn } from "child_process";
import { readFile } from "fs/promises";
import { homedir } from "os";
import { join } from "path";

export const MAX_SOURCE_IMAGE_BYTES = 20_000_000;
export const MAX_ATTACHMENT_DATA_CHARS = 350_000;
export const MAX_ATTACHMENT_DIMENSION = 1200;

const RESIZE_TIMEOUT_MS = 30_000;

export function base64Chars(byteLength: number): number {
	return Math.floor((byteLength + 2) / 3) * 4;
}

export interface ImageDimensions {
	width: number;
	height: number;
}

function pngDimensions(bytes: Buffer): ImageDimensions | undefined {
	if (bytes.length < 24) return undefined;
	if (bytes.toString("latin1", 12, 16) !== "IHDR") return undefined;
	return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function gifDimensions(bytes: Buffer): ImageDimensions | undefined {
	if (bytes.length < 10) return undefined;
	return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
}

function bmpDimensions(bytes: Buffer): ImageDimensions | undefined {
	if (bytes.length < 26) return undefined;
	return { width: Math.abs(bytes.readInt32LE(18)), height: Math.abs(bytes.readInt32LE(22)) };
}

function jpegDimensions(bytes: Buffer): ImageDimensions | undefined {
	let offset = 2;
	while (offset + 9 < bytes.length) {
		if (bytes[offset] !== 0xff) {
			offset++;
			continue;
		}
		const marker = bytes[offset + 1]!;
		if (marker === 0xff) {
			offset++;
			continue;
		}
		if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
			offset += 2;
			continue;
		}
		const length = bytes.readUInt16BE(offset + 2);
		const isStartOfFrame =
			marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
		if (isStartOfFrame) {
			return { width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5) };
		}
		if (marker === 0xda) return undefined;
		offset += 2 + length;
	}
	return undefined;
}

function webpDimensions(bytes: Buffer): ImageDimensions | undefined {
	if (bytes.length < 30) return undefined;
	const chunk = bytes.toString("latin1", 12, 16);
	if (chunk === "VP8 ") {
		return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
	}
	if (chunk === "VP8L") {
		const bits = bytes.readUInt32LE(21);
		return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
	}
	if (chunk === "VP8X") {
		const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
		const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
		return { width, height };
	}
	return undefined;
}

export function imageDimensions(bytes: Buffer, mimeType: string): ImageDimensions | undefined {
	let parsed: ImageDimensions | undefined;
	if (mimeType === "image/png") parsed = pngDimensions(bytes);
	else if (mimeType === "image/gif") parsed = gifDimensions(bytes);
	else if (mimeType === "image/bmp") parsed = bmpDimensions(bytes);
	else if (mimeType === "image/jpeg") parsed = jpegDimensions(bytes);
	else if (mimeType === "image/webp") parsed = webpDimensions(bytes);
	if (!parsed) return undefined;
	if (!Number.isInteger(parsed.width) || !Number.isInteger(parsed.height)) return undefined;
	if (parsed.width < 1 || parsed.height < 1) return undefined;
	return parsed;
}

const RESIZE_PROGRAM = [
	"import base64,io,json,sys",
	"from PIL import Image, ImageOps",
	"src,maxdim,maxchars=sys.argv[1],int(sys.argv[2]),int(sys.argv[3])",
	"data=open(src,'rb').read()",
	"img=Image.open(io.BytesIO(data))",
	"animated=bool(getattr(img,'is_animated',False))",
	"if animated: img.seek(0)",
	"img=ImageOps.exif_transpose(img)",
	"transparent=img.mode in ('RGBA','LA') or (img.mode=='P' and 'transparency' in img.info)",
	"notes=[]",
	"if animated: notes.append('animated image flattened to first frame')",
	"if transparent: notes.append('transparent pixels composited on #888888 background')",
	"if transparent:",
	"    rgba=img.convert('RGBA')",
	"    bg=Image.new('RGB',rgba.size,'#888888')",
	"    bg.paste(rgba,mask=rgba.split()[-1])",
	"    img=bg",
	"else:",
	"    img=img.convert('RGB')",
	"ow,oh=img.size",
	"scale=min(1.0,maxdim/max(ow,oh))",
	"tw=max(1,round(ow*scale))",
	"th=max(1,round(oh*scale))",
	"def b64chars(b): return ((len(b)+2)//3)*4",
	"while tw>=1 and th>=1:",
	"    r=img.resize((tw,th),Image.Resampling.LANCZOS)",
	"    for q in (82,72,60,48,36):",
	"        buf=io.BytesIO()",
	"        r.save(buf,format='JPEG',quality=q,optimize=True,progressive=True)",
	"        c=buf.getvalue()",
	"        if b64chars(c)<=maxchars:",
	"            note='original %dx%d; attached %dx%d JPEG at quality %d'%(ow,oh,tw,th,q)",
	"            if notes: note=note+'; '+'; '.join(notes)",
	"            sys.stdout.write(json.dumps({'ok':True,'data':base64.b64encode(c).decode('ascii'),'mimeType':'image/jpeg','note':note}))",
	"            raise SystemExit(0)",
	"    nw=max(1,int(tw*0.75))",
	"    nh=max(1,int(th*0.75))",
	"    if nw==tw and nh==th: break",
	"    tw,th=nw,nh",
	"sys.stdout.write(json.dumps({'ok':False,'reason':'the image could not be compressed below the payload cap even at minimum size'}))",
].join("\n");

export function pythonCandidates(): string[] {
	const home = process.env.HOME && process.env.HOME.length > 0 ? process.env.HOME : homedir();
	return [join(home, ".prime", "agent", "kernel-venv", "bin", "python"), "python3", "python"];
}

interface ResizeOutcome {
	ok: boolean;
	data?: string;
	mimeType?: string;
	note?: string;
	reason?: string;
}

function runPython(
	command: string,
	args: string[],
	signal: AbortSignal | undefined,
): Promise<{ code: number | null; stdout: string; stderr: string } | undefined> {
	return new Promise((resolve) => {
		let child;
		try {
			child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
		} catch {
			resolve(undefined);
			return;
		}
		let stdout = "";
		let stderr = "";
		let settled = false;
		const finish = (value: { code: number | null; stdout: string; stderr: string } | undefined) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolve(value);
		};
		const onAbort = () => {
			child.kill("SIGKILL");
			finish(undefined);
		};
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			finish(undefined);
		}, RESIZE_TIMEOUT_MS);
		child.stdout.on("data", (chunk) => {
			stdout += String(chunk);
		});
		child.stderr.on("data", (chunk) => {
			stderr += String(chunk);
		});
		child.on("error", () => finish(undefined));
		child.on("close", (code) => finish({ code, stdout, stderr }));
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

export async function resizeWithPython(
	absolutePath: string,
	signal: AbortSignal | undefined,
	candidates: string[] = pythonCandidates(),
): Promise<ResizeOutcome> {
	const args = [
		"-c",
		RESIZE_PROGRAM,
		absolutePath,
		String(MAX_ATTACHMENT_DIMENSION),
		String(MAX_ATTACHMENT_DATA_CHARS),
	];
	for (const command of candidates) {
		const run = await runPython(command, args, signal);
		if (!run || run.code !== 0 || run.stdout.length === 0) continue;
		try {
			const parsed = JSON.parse(run.stdout) as ResizeOutcome;
			if (typeof parsed.ok === "boolean") return parsed;
		} catch {
			continue;
		}
	}
	return {
		ok: false,
		reason: "no Python interpreter with Pillow was available to downscale it",
	};
}

export type ImageAttachment =
	| { ok: true; data: string; mimeType: string; bytes: number; dataChars: number; note?: string }
	| { ok: false; reason: string };

export async function buildImageAttachment(
	absolutePath: string,
	mimeType: string,
	byteSize: number,
	signal?: AbortSignal,
	resize: typeof resizeWithPython = resizeWithPython,
): Promise<ImageAttachment> {
	if (byteSize > MAX_SOURCE_IMAGE_BYTES) {
		return {
			ok: false,
			reason: `the file is ${Math.round(byteSize / 1_000_000)}MB, above the ${MAX_SOURCE_IMAGE_BYTES / 1_000_000}MB source limit`,
		};
	}
	let bytes: Buffer;
	try {
		bytes = await readFile(absolutePath);
	} catch (error) {
		return { ok: false, reason: `the file could not be read (${error instanceof Error ? error.message : String(error)})` };
	}
	const dimensions = imageDimensions(bytes, mimeType);
	const fitsPayload =
		bytes.length <= Math.floor((MAX_ATTACHMENT_DATA_CHARS * 3) / 4) &&
		base64Chars(bytes.length) <= MAX_ATTACHMENT_DATA_CHARS;
	if (dimensions && fitsPayload && Math.max(dimensions.width, dimensions.height) <= MAX_ATTACHMENT_DIMENSION) {
		const data = bytes.toString("base64");
		return { ok: true, data, mimeType, bytes: bytes.length, dataChars: data.length };
	}
	const resized = await resize(absolutePath, signal);
	if (!resized.ok || !resized.data || !resized.mimeType) {
		return { ok: false, reason: resized.reason ?? "the image could not be prepared for inline viewing" };
	}
	return {
		ok: true,
		data: resized.data,
		mimeType: resized.mimeType,
		bytes: Math.floor((resized.data.length * 3) / 4),
		dataChars: resized.data.length,
		...(resized.note ? { note: resized.note } : {}),
	};
}

export function modelAcceptsImages(model: unknown): boolean {
	const input = (model as { input?: unknown } | undefined)?.input;
	return Array.isArray(input) && input.includes("image");
}
