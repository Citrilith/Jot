// An in-memory shop for the example: a catalogue, one shopper's cart and
// orders, and the loaders and actions the JOTL screens use. A real server
// would use a database and a session per shopper.
import { navigate } from 'jotlang-server'

const money = (cents) => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`

const collections = [
  { id: 'bags', name: 'Bags', image: 'bags.jpg', countLabel: '24 styles' },
  { id: 'knitwear', name: 'Knitwear', image: 'knitwear.jpg', countLabel: '18 styles' },
  { id: 'ceramics', name: 'Ceramics', image: 'ceramics.jpg', countLabel: '31 pieces' },
  { id: 'linen', name: 'Linen', image: 'linen.jpg', countLabel: '12 styles' },
  { id: 'candles', name: 'Candles', image: 'candles.jpg', countLabel: '9 scents' },
]

const products = [
  { id: 'tote', name: 'Canvas tote', price: 4800, collection: 'bags', badge: 'new', image: 'tote.jpg', blurb: 'Waxed cotton with leather straps.', details: ['Waxed cotton canvas', 'Vegetable-tanned leather straps', '38 × 42 × 12 cm'] },
  { id: 'throw', name: 'Wool throw', price: 12000, collection: 'knitwear', badge: 'low', image: 'throw.jpg', blurb: 'Lambswool, woven in Wales.', details: ['100% lambswool', '130 × 180 cm', 'Dry clean'] },
  { id: 'mug', name: 'Stoneware mug', price: 2200, collection: 'ceramics', image: 'mug.jpg', blurb: 'Hand-glazed, 350 ml.', details: ['Hand-glazed stoneware', '350 ml', 'Dishwasher safe'] },
  { id: 'shirt', name: 'Linen shirt', price: 7200, collection: 'linen', soldOut: true, image: 'shirt.jpg', blurb: 'Garment-dyed European linen.', details: ['European linen', 'Garment-dyed', 'Relaxed fit'] },
]

export function createStore() {
  const cart = new Map() // product id → quantity
  const orders = new Map()
  let subscribed = null
  let nextOrder = 1001

  const productView = (p) => ({
    id: p.id,
    name: p.name,
    image: p.image,
    blurb: p.blurb,
    badge: p.badge ?? null,
    soldOut: p.soldOut === true,
    priceLabel: money(p.price),
    path: `/products/${p.id}`,
    addLabel: `Add ${p.name} to cart`,
    soldOutLabel: `${p.name} is sold out`,
  })

  const cartView = () => {
    const lines = [...cart].map(([id, qty]) => ({ product: products.find((x) => x.id === id), qty }))
    return {
      items: lines.map(({ product, qty }) => ({
        id: product.id,
        name: product.name,
        qty,
        lineLabel: money(product.price * qty),
        removeLabel: `Remove ${product.name}`,
      })),
      count: lines.reduce((sum, l) => sum + l.qty, 0),
      totalLabel: money(lines.reduce((sum, l) => sum + l.product.price * l.qty, 0)),
    }
  }

  const notFound = () => new Response(JSON.stringify({ error: 'not-found' }), { status: 404, headers: { 'content-type': 'application/json' } })
  const rejected = () => new Response(JSON.stringify({ error: 'rejected' }), { status: 422, headers: { 'content-type': 'application/json' } })

  return {
    load: {
      '/': () => ({
        cart: cartView(),
        hero: {
          title: 'The autumn edit',
          subtitle: 'Warm layers, made to last.',
          action: 'Shop the edit',
          path: '/collections/knitwear',
          image: 'hero-autumn.jpg',
          alt: 'Wool throws and a canvas tote on a bench',
        },
        collections: collections.map((c) => ({ ...c, path: `/collections/${c.id}` })),
        products: products.map(productView),
        subscribed,
      }),
      '/products/:id': ({ params }) => {
        const p = products.find((x) => x.id === params.id)
        if (!p) return notFound()
        return { product: { ...productView(p), description: p.blurb, details: p.details }, cart: cartView() }
      },
      '/collections/:id': ({ params }) => {
        const c = collections.find((x) => x.id === params.id)
        if (!c) return notFound()
        return { collection: c, products: products.filter((p) => p.collection === c.id).map(productView) }
      },
      '/cart': () => ({ cart: cartView(), shopper: { email: subscribed } }),
      '/orders/:id': ({ params }) => {
        const order = orders.get(params.id)
        return order ? { order } : notFound()
      },
    },

    actions: {
      '/cart/add': ({ args }) => {
        const id = String(args[0])
        if (!products.some((p) => p.id === id && !p.soldOut)) return rejected()
        cart.set(id, (cart.get(id) ?? 0) + 1)
      },
      '/cart/remove': ({ args }) => {
        cart.delete(String(args[0]))
      },
      '/subscribe': ({ form }) => {
        const email = String(form.email ?? '').trim()
        if (!email.includes('@')) return rejected()
        subscribed = email
      },
      '/checkout': ({ form }) => {
        const name = String(form.name ?? '').trim()
        const email = String(form.email ?? '').trim()
        if (cart.size === 0 || name === '' || !email.includes('@')) return rejected()
        const id = String(nextOrder++)
        const { items, totalLabel } = cartView()
        orders.set(id, { number: `#${id}`, name, email, gift: form.gift === true, items, totalLabel })
        cart.clear()
        return navigate(`/orders/${id}`)
      },
    },
  }
}
