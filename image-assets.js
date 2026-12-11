import { key } from './workbook.js'

export const imagePattern = /\.(png|jpe?g|jfif|webp)$/i
export const imageStem = (name) => name.replace(imagePattern, '')

export function assetsIndex(entries, keysFor = (asset) => [asset.path, asset.name, imageStem(asset.name)].map(key)) {
  const index = new Map()
  for (const asset of entries) {
    if (!imagePattern.test(asset.name)) continue
    for (const value of new Set(keysFor(asset))) {
      if (!index.has(value)) index.set(value, [])
      index.get(value).push(asset)
    }
  }
  return index
}

export const assetChoiceId = (asset) => asset.source === 'drive'
  ? JSON.stringify(['drive', asset.id, asset.version])
  : JSON.stringify(['local', asset.path, asset.file.size, asset.file.lastModified])

export function describeFiles(assets) {
  const paths = new Map()
  for (const asset of assets) paths.set(asset.path, (paths.get(asset.path) || 0) + 1)
  return assets.map((asset) => ({
    id: assetChoiceId(asset),
    label: asset.path + (paths.get(asset.path) > 1 && asset.source === 'drive' ? ' · Drive ID ' + asset.id : ''),
  }))
}
