import type { TripPhoto } from "./model"

const maximumSourceBytes = 12_000_000
const maximumPhotoDataUrlLength = 1_100_000
const longestEdge = 1600
const maximumPixels = 40_000_000

function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error("This photo could not be prepared on this device."))
    reader.onload = () => typeof reader.result === "string"
      ? resolve(reader.result)
      : reject(new Error("This photo could not be prepared on this device."))
    reader.readAsDataURL(blob)
  })
}

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob
      ? resolve(blob)
      : reject(new Error("This photo could not be compressed on this device.")), "image/jpeg", 0.82)
  })
}

/** Re-encodes a user-selected image locally, which strips EXIF/GPS metadata before saving. */
export async function preparePrivatePhoto(
  file: File,
  caption: string,
  rights: TripPhoto["rights"],
  now = new Date(),
): Promise<TripPhoto> {
  if (!(["image/jpeg", "image/png", "image/webp"] as string[]).includes(file.type)) {
    throw new Error("Choose a JPEG, PNG or WebP image. Animated images and SVG are not supported.")
  }
  if (file.size <= 0 || file.size > maximumSourceBytes) {
    throw new Error("Choose an image smaller than 12 MB.")
  }

  const objectUrl = URL.createObjectURL(file)
  let bitmap: ImageBitmap | null = null
  try {
    let source: CanvasImageSource
    let width: number
    let height: number
    if (typeof createImageBitmap === "function") {
      bitmap = await createImageBitmap(file)
      source = bitmap
      width = bitmap.width
      height = bitmap.height
    } else {
      const image = new Image()
      image.src = objectUrl
      await image.decode()
      source = image
      width = image.naturalWidth
      height = image.naturalHeight
    }
    if (!width || !height || width > 16000 || height > 16000 || width * height > maximumPixels) {
      throw new Error("This image is too large to prepare safely on this device.")
    }
    const scale = Math.min(1, longestEdge / Math.max(width, height))
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const context = canvas.getContext("2d", { alpha: false })
    if (!context) throw new Error("This browser cannot prepare a private photo.")
    context.fillStyle = "#fff"
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = "high"
    context.drawImage(source, 0, 0, canvas.width, canvas.height)
    const processed = await canvasBlob(canvas)
    canvas.width = 0
    canvas.height = 0
    if (processed.type !== "image/jpeg") throw new Error("This browser cannot prepare a private JPEG photo.")
    const dataUrl = await readDataUrl(processed)
    if (dataUrl.length > maximumPhotoDataUrlLength) {
      throw new Error("This photo is still too large after compression. Choose a smaller image.")
    }
    return {
      id: `user-photo:${crypto.randomUUID()}`,
      dataUrl,
      caption: caption.trim().slice(0, 300),
      rights,
      addedAt: now.toISOString(),
    }
  } catch (error) {
    if (error instanceof Error && /^(Choose|This image|This browser|This photo)/.test(error.message)) throw error
    throw new Error("This image could not be opened. Choose a supported JPEG, PNG or WebP file.", { cause: error })
  } finally {
    bitmap?.close()
    URL.revokeObjectURL(objectUrl)
  }
}
