declare module "next/dist/compiled/image-size" {
  export function imageSize(buffer: Buffer): { width: number; height: number; type?: string }
}
