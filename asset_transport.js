import * as T from 'three';

export async function readPacket(packet) {
    const url = new URL(packet.path, import.meta.url);
    url.searchParams.set('h', packet.sha256.slice(0, 12));
    const response = await fetch(url);
    if (!response.ok) throw new Error('城市资源加载失败 ' + response.status + ' ' + packet.path);

    // Static hosts can serve the pack as raw bytes or decode Content-Encoding first.
    const bytes = await response.arrayBuffer();
    if (packet.codec !== 'gzip') return bytes;

    const marker = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
    if (marker[0] !== 0x1f || marker[1] !== 0x8b) return bytes;
    if (!globalThis.DecompressionStream) throw new Error('请使用支持 Gzip 流解压的新版浏览器。');

    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).arrayBuffer();
}

export async function readHDR(loader, packet) {
    const decoded = loader.parse(await readPacket(packet));
    const tex = new T.DataTexture(decoded.data, decoded.width, decoded.height, T.RGBAFormat, decoded.type);
    tex.colorSpace = T.LinearSRGBColorSpace;
    tex.minFilter = T.LinearFilter;
    tex.magFilter = T.LinearFilter;
    tex.generateMipmaps = false;
    tex.flipY = true;
    tex.needsUpdate = true;
    return tex;
}

export async function readCity(loader, packet) {
    const base = new URL('.', new URL(packet.path, import.meta.url)).href;
    return loader.parseAsync(await readPacket(packet), base);
}

