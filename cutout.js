import wasmLoaderUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url'
import wasmBinaryUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url'

let segmenterPromise

function loadSegmenter() {
  if (!segmenterPromise) {
    const base = import.meta.env.BASE_URL.replace(/\/?$/, '/')
    segmenterPromise = import('@mediapipe/tasks-vision').then(({ ImageSegmenter }) =>
      ImageSegmenter.createFromOptions({
        wasmLoaderPath: new URL(wasmLoaderUrl, self.location.href).href,
        wasmBinaryPath: new URL(wasmBinaryUrl, self.location.href).href,
      }, {
        baseOptions: {
          modelAssetPath: new URL(base + 'models/selfie_segmenter.tflite', self.location.href).href,
          delegate: 'CPU',
        },
        canvas: new OffscreenCanvas(1, 1),
        runningMode: 'IMAGE',
        outputConfidenceMasks: true,
        outputCategoryMask: false,
      })
    ).catch((error) => {
      throw new Error('The browser could not start background removal. Try again or supply a transparent cutout. ' + error.message)
    })
  }
  return segmenterPromise
}

export async function removeBackground(canvas) {
  const segmenter = await loadSegmenter()
  const scale = Math.min(1, 512 / Math.max(canvas.width, canvas.height))
  const width = Math.max(1, Math.round(canvas.width * scale))
  const height = Math.max(1, Math.round(canvas.height * scale))
  const input = await createImageBitmap(canvas, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' })
  try {
    let alphaMask
    segmenter.segment(input, ({ confidenceMasks }) => {
      // The pinned square model exposes one confidence mask labelled "selfie".
      const person = confidenceMasks?.[0]
      if (!person) return
      const probabilities = person.getAsFloat32Array()
      alphaMask = new OffscreenCanvas(person.width, person.height)
      const context = alphaMask.getContext('2d')
      const pixels = context.createImageData(person.width, person.height)
      for (let i = 0; i < probabilities.length; i++) {
        // Soften the transition at the edge while removing low-confidence background.
        const p = Math.max(0, Math.min(1, (probabilities[i] - .2) / .6))
        pixels.data[i * 4 + 3] = Math.round(255 * p * p * (3 - 2 * p))
      }
      context.putImageData(pixels, 0, 0)
    })
    if (!alphaMask) throw new Error('Background removal did not produce a person mask.')
    const context = canvas.getContext('2d')
    context.save()
    context.globalCompositeOperation = 'destination-in'
    context.drawImage(alphaMask, 0, 0, canvas.width, canvas.height)
    context.restore()
  } finally {
    input.close()
  }
}
