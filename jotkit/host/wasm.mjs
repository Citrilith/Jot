/** No imports, network, evaluation or implicit persistence. One handle owns one model. */
export async function openModel(bytes) {
  const instance = bytes instanceof WebAssembly.Module
    ? new WebAssembly.Instance(bytes, {})
    : (await WebAssembly.instantiate(bytes, {})).instance
  const { memory, jot_abi, jot_open, jot_close, jot_prepare, jot_send, jot_size } = instance.exports
  if (jot_abi?.() !== 1) throw new Error('Incompatible JotKit runtime.')
  let handle = jot_open() >>> 0
  if (!handle) throw new Error('The model could not start.')
  const encoder = new TextEncoder()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  function send(message) {
    if (!handle) throw new Error('This model is closed.')
    const input = encoder.encode(JSON.stringify(message))
    const ptr = jot_prepare(handle, input.byteLength) >>> 0
    if (!ptr) throw new Error('The request could not fit in the input buffer.')
    new Uint8Array(memory.buffer, ptr, input.byteLength).set(input)
    const out = jot_send(handle) >>> 0
    const size = jot_size(handle) >>> 0
    if (!out || !size) throw new Error('The runtime did not return a response.')
    return JSON.parse(decoder.decode(new Uint8Array(memory.buffer, out, size)))
  }
  send.close = () => {
    if (handle) jot_close(handle)
    handle = 0
  }
  return send
}
