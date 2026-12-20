// Match the CLI manifest. Keep srcset descriptors out of interpolated markup.
function validURL(value) {
  if (typeof value!=='string' || /[^\x21-\x7e]|[,\\<>"#`]/.test(value)) return false
  if (value.startsWith('/') && !value.startsWith('//')) return true
  if (!/^https:\/\/[^/@%?#]+(?:[/?]|$)/.test(value)) return false
  try {
    const url = new URL(value)
    return !!url.hostname && !url.username && !url.password
  } catch { return false }
}

function length(token, viewport) {
  const m=/^([1-9]\d*)(px|rem|vw)$/.exec(token)
  return !!m && (viewport || m[2]!=='vw') && Number(m[1])<=65535
}

function validSizes(sizes) {
  if (typeof sizes!=='string' || sizes.length>512 || /[^\x20-\x7e]/.test(sizes)) return false
  const parts = sizes.split(',').map(p=>p.trim())
  return length(parts.pop(),true) && parts.every(p=>{
    const m=/^\((?:min|max)-width: *([^)]*?) *\) *(.*)$/.exec(p)
    return m && length(m[1],false) && length(m[2],true)
  })
}

export function imageCatalog(manifest) {
  if (manifest===undefined) return
  if (!manifest || typeof manifest!=='object' || Array.isArray(manifest)) throw new Error('Expected an image manifest.')
  const catalog = new Map()
  for (const [src,image] of Object.entries(manifest)) {
    if (!validURL(src) || !validSizes(image?.sizes) || Object.keys(image).length!==2 ||
        !Array.isArray(image.sources) || !image.sources.length || image.sources.length>32) {
      throw new Error('Expected an image URL, sizes and 1–32 sources.')
    }
    let last=0
    const srcset=image.sources.map(source=>{
      if (!validURL(source?.src) || Object.keys(source).length!==2 || !Number.isInteger(source.width) ||
          source.width<=last || source.width>65535) {
        throw new Error('Expected a single candidate URL with increasing integer widths.')
      }
      last=source.width
      return source.src+' '+source.width+'w'
    }).join(', ')
    catalog.set(src,{sizes:image.sizes,srcset})
  }
  return catalog
}
