// GENERATED CODE — DO NOT EDIT.
// Source: storefront.jot (JOTL 0.5)
// Regenerate: jotl compile storefront.jot --target flutter-dart -o <this file>

import 'package:flutter/widgets.dart';
import 'package:jotl_flutter/jotl_flutter.dart';

/// The JOTL IR compiled from `storefront.jot`.
const String storefrontIr = r'''
{
  "jotl": "0.5",
  "meta": {
    "title": "Lumen — Shop"
  },
  "breakpoints": {
    "tablet": 640,
    "desktop": 1024,
    "wide": 1440
  },
  "children": [
    {
      "tag": "header",
      "attrs": {
        "gap": "sm"
      },
      "children": [
        {
          "tag": "flex",
          "attrs": {
            "dir": "row",
            "justify": "between",
            "align": "center",
            "gap": "md"
          },
          "children": [
            {
              "tag": "brand",
              "content": [
                "Lumen"
              ]
            },
            {
              "tag": "flex",
              "attrs": {
                "dir": "row",
                "align": "center",
                "gap": "sm"
              },
              "children": [
                {
                  "tag": "button",
                  "variant": "ghost",
                  "on": {
                    "press": {
                      "action": "openSearch"
                    }
                  },
                  "aria": {
                    "label": "Search"
                  },
                  "data": {
                    "testid": "search"
                  },
                  "content": [
                    {
                      "tag": "icon",
                      "attrs": {
                        "name": "search"
                      }
                    }
                  ]
                },
                {
                  "tag": "button",
                  "variant": "primary",
                  "on": {
                    "press": {
                      "action": "openCart"
                    }
                  },
                  "data": {
                    "testid": "cart"
                  },
                  "content": [
                    {
                      "tag": "icon",
                      "attrs": {
                        "name": "cart"
                      }
                    },
                    " Cart (2)"
                  ]
                }
              ]
            }
          ]
        },
        {
          "tag": "nav",
          "children": [
            {
              "tag": "links",
              "attrs": {
                "gap": "lg"
              },
              "children": [
                {
                  "tag": "item",
                  "content": [
                    {
                      "tag": "link",
                      "attrs": {
                        "url": "/new"
                      },
                      "content": [
                        "New in"
                      ]
                    }
                  ]
                },
                {
                  "tag": "item",
                  "content": [
                    {
                      "tag": "link",
                      "attrs": {
                        "url": "/bags"
                      },
                      "content": [
                        "Bags"
                      ]
                    }
                  ]
                },
                {
                  "tag": "item",
                  "content": [
                    {
                      "tag": "link",
                      "attrs": {
                        "url": "/knitwear"
                      },
                      "content": [
                        "Knitwear"
                      ]
                    }
                  ]
                },
                {
                  "tag": "item",
                  "content": [
                    {
                      "tag": "link",
                      "attrs": {
                        "url": "/home"
                      },
                      "content": [
                        "Home"
                      ]
                    }
                  ]
                },
                {
                  "tag": "item",
                  "content": [
                    {
                      "tag": "link",
                      "attrs": {
                        "url": "/sale"
                      },
                      "content": [
                        "Sale"
                      ]
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    },
    {
      "tag": "stack",
      "attrs": {
        "pad": "md"
      },
      "data": {
        "testid": "hero"
      },
      "children": [
        {
          "tag": "image",
          "attrs": {
            "src": "hero-autumn.jpg",
            "alt": "Wool throws and a canvas tote on a bench",
            "ratio": 0.8
          },
          "responsive": {
            "ratio": [
              {
                "min": 640,
                "value": 1.7777777777777777
              },
              {
                "min": 1024,
                "value": 2.3333333333333335
              }
            ]
          }
        },
        {
          "tag": "card",
          "variant": "elevated",
          "attrs": {
            "pin": "bottom-left",
            "pad": "lg",
            "gap": "sm"
          },
          "children": [
            {
              "tag": "heading",
              "variant": "2",
              "content": [
                "The autumn edit"
              ]
            },
            {
              "tag": "text",
              "variant": "lead",
              "content": [
                "Warm layers, made to last."
              ]
            },
            {
              "tag": "flex",
              "attrs": {
                "dir": "row",
                "gap": "sm"
              },
              "children": [
                {
                  "tag": "button",
                  "variant": "primary",
                  "on": {
                    "press": {
                      "action": "shop",
                      "args": [
                        "autumn"
                      ]
                    }
                  },
                  "data": {
                    "testid": "shop-autumn"
                  },
                  "content": [
                    "Shop the edit"
                  ]
                }
              ]
            }
          ]
        }
      ]
    },
    {
      "tag": "section",
      "attrs": {
        "gap": "sm"
      },
      "children": [
        {
          "tag": "heading",
          "variant": "3",
          "content": [
            "Shop by collection"
          ]
        },
        {
          "tag": "carousel",
          "variant": "snap",
          "attrs": {
            "gap": "md",
            "item-width": 240
          },
          "data": {
            "testid": "collections"
          },
          "children": [
            {
              "tag": "card",
              "variant": "flat",
              "attrs": {
                "pad": "none",
                "gap": "none"
              },
              "on": {
                "press": {
                  "action": "collection",
                  "args": [
                    "bags"
                  ]
                }
              },
              "children": [
                {
                  "tag": "image",
                  "attrs": {
                    "src": "bags.jpg",
                    "alt": "Bags",
                    "ratio": 1.3333333333333333
                  }
                },
                {
                  "tag": "bare",
                  "attrs": {
                    "pad": "md"
                  },
                  "children": [
                    {
                      "tag": "heading",
                      "variant": "5",
                      "content": [
                        "Bags"
                      ]
                    },
                    {
                      "tag": "text",
                      "variant": "muted",
                      "content": [
                        "24 styles"
                      ]
                    }
                  ]
                }
              ]
            },
            {
              "tag": "card",
              "variant": "flat",
              "attrs": {
                "pad": "none",
                "gap": "none"
              },
              "on": {
                "press": {
                  "action": "collection",
                  "args": [
                    "knitwear"
                  ]
                }
              },
              "children": [
                {
                  "tag": "image",
                  "attrs": {
                    "src": "knitwear.jpg",
                    "alt": "Knitwear",
                    "ratio": 1.3333333333333333
                  }
                },
                {
                  "tag": "bare",
                  "attrs": {
                    "pad": "md"
                  },
                  "children": [
                    {
                      "tag": "heading",
                      "variant": "5",
                      "content": [
                        "Knitwear"
                      ]
                    },
                    {
                      "tag": "text",
                      "variant": "muted",
                      "content": [
                        "18 styles"
                      ]
                    }
                  ]
                }
              ]
            },
            {
              "tag": "card",
              "variant": "flat",
              "attrs": {
                "pad": "none",
                "gap": "none"
              },
              "on": {
                "press": {
                  "action": "collection",
                  "args": [
                    "ceramics"
                  ]
                }
              },
              "children": [
                {
                  "tag": "image",
                  "attrs": {
                    "src": "ceramics.jpg",
                    "alt": "Ceramics",
                    "ratio": 1.3333333333333333
                  }
                },
                {
                  "tag": "bare",
                  "attrs": {
                    "pad": "md"
                  },
                  "children": [
                    {
                      "tag": "heading",
                      "variant": "5",
                      "content": [
                        "Ceramics"
                      ]
                    },
                    {
                      "tag": "text",
                      "variant": "muted",
                      "content": [
                        "31 pieces"
                      ]
                    }
                  ]
                }
              ]
            },
            {
              "tag": "card",
              "variant": "flat",
              "attrs": {
                "pad": "none",
                "gap": "none"
              },
              "on": {
                "press": {
                  "action": "collection",
                  "args": [
                    "linen"
                  ]
                }
              },
              "children": [
                {
                  "tag": "image",
                  "attrs": {
                    "src": "linen.jpg",
                    "alt": "Linen",
                    "ratio": 1.3333333333333333
                  }
                },
                {
                  "tag": "bare",
                  "attrs": {
                    "pad": "md"
                  },
                  "children": [
                    {
                      "tag": "heading",
                      "variant": "5",
                      "content": [
                        "Linen"
                      ]
                    },
                    {
                      "tag": "text",
                      "variant": "muted",
                      "content": [
                        "12 styles"
                      ]
                    }
                  ]
                }
              ]
            },
            {
              "tag": "card",
              "variant": "flat",
              "attrs": {
                "pad": "none",
                "gap": "none"
              },
              "on": {
                "press": {
                  "action": "collection",
                  "args": [
                    "candles"
                  ]
                }
              },
              "children": [
                {
                  "tag": "image",
                  "attrs": {
                    "src": "candles.jpg",
                    "alt": "Candles",
                    "ratio": 1.3333333333333333
                  }
                },
                {
                  "tag": "bare",
                  "attrs": {
                    "pad": "md"
                  },
                  "children": [
                    {
                      "tag": "heading",
                      "variant": "5",
                      "content": [
                        "Candles"
                      ]
                    },
                    {
                      "tag": "text",
                      "variant": "muted",
                      "content": [
                        "9 scents"
                      ]
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    },
    {
      "tag": "section",
      "attrs": {
        "gap": "md"
      },
      "children": [
        {
          "tag": "flex",
          "attrs": {
            "dir": "row",
            "justify": "between",
            "align": "center"
          },
          "children": [
            {
              "tag": "heading",
              "variant": "3",
              "content": [
                "New this week"
              ]
            },
            {
              "tag": "text",
              "variant": "body",
              "content": [
                {
                  "tag": "link",
                  "attrs": {
                    "url": "/new"
                  },
                  "content": [
                    "View all"
                  ]
                }
              ]
            }
          ]
        },
        {
          "tag": "grid",
          "variant": "flow",
          "attrs": {
            "cols": {
              "mode": "count",
              "max": 1
            },
            "gap": "md"
          },
          "responsive": {
            "cols": [
              {
                "min": 640,
                "value": {
                  "mode": "count",
                  "max": 2
                }
              },
              {
                "min": 1024,
                "value": {
                  "mode": "count",
                  "max": 4
                }
              }
            ]
          },
          "data": {
            "testid": "products"
          },
          "children": [
            {
              "tag": "card",
              "variant": "bordered",
              "attrs": {
                "pad": "none",
                "gap": "none"
              },
              "data": {
                "testid": "p1"
              },
              "children": [
                {
                  "tag": "image",
                  "attrs": {
                    "src": "tote.jpg",
                    "alt": "Canvas tote",
                    "ratio": 1.3333333333333333
                  }
                },
                {
                  "tag": "bare",
                  "attrs": {
                    "pad": "md",
                    "gap": "sm"
                  },
                  "children": [
                    {
                      "tag": "flex",
                      "attrs": {
                        "dir": "row",
                        "justify": "between",
                        "align": "center",
                        "gap": "sm"
                      },
                      "children": [
                        {
                          "tag": "heading",
                          "variant": "5",
                          "content": [
                            "Canvas tote"
                          ]
                        },
                        {
                          "tag": "text",
                          "variant": "body",
                          "content": [
                            {
                              "tag": "badge",
                              "variant": "success",
                              "content": [
                                "New"
                              ]
                            }
                          ]
                        }
                      ]
                    },
                    {
                      "tag": "text",
                      "variant": "body",
                      "content": [
                        {
                          "tag": "strong",
                          "content": [
                            "$48"
                          ]
                        }
                      ]
                    },
                    {
                      "tag": "text",
                      "variant": "muted",
                      "content": [
                        "Waxed cotton with leather straps."
                      ]
                    },
                    {
                      "tag": "button",
                      "variant": "primary",
                      "on": {
                        "press": {
                          "action": "addToCart",
                          "args": [
                            "tote"
                          ]
                        }
                      },
                      "aria": {
                        "label": "Add Canvas tote to cart"
                      },
                      "content": [
                        "Add to cart"
                      ]
                    }
                  ]
                }
              ]
            },
            {
              "tag": "card",
              "variant": "bordered",
              "attrs": {
                "pad": "none",
                "gap": "none"
              },
              "data": {
                "testid": "p2"
              },
              "children": [
                {
                  "tag": "image",
                  "attrs": {
                    "src": "throw.jpg",
                    "alt": "Wool throw",
                    "ratio": 1.3333333333333333
                  }
                },
                {
                  "tag": "bare",
                  "attrs": {
                    "pad": "md",
                    "gap": "sm"
                  },
                  "children": [
                    {
                      "tag": "flex",
                      "attrs": {
                        "dir": "row",
                        "justify": "between",
                        "align": "center",
                        "gap": "sm"
                      },
                      "children": [
                        {
                          "tag": "heading",
                          "variant": "5",
                          "content": [
                            "Wool throw"
                          ]
                        },
                        {
                          "tag": "text",
                          "variant": "body",
                          "content": [
                            {
                              "tag": "badge",
                              "variant": "warning",
                              "content": [
                                "Low stock"
                              ]
                            }
                          ]
                        }
                      ]
                    },
                    {
                      "tag": "text",
                      "variant": "body",
                      "content": [
                        {
                          "tag": "strong",
                          "content": [
                            "$120"
                          ]
                        }
                      ]
                    },
                    {
                      "tag": "text",
                      "variant": "muted",
                      "content": [
                        "Lambswool, woven in Wales."
                      ]
                    },
                    {
                      "tag": "button",
                      "variant": "primary",
                      "on": {
                        "press": {
                          "action": "addToCart",
                          "args": [
                            "throw"
                          ]
                        }
                      },
                      "aria": {
                        "label": "Add Wool throw to cart"
                      },
                      "content": [
                        "Add to cart"
                      ]
                    }
                  ]
                }
              ]
            },
            {
              "tag": "card",
              "variant": "bordered",
              "attrs": {
                "pad": "none",
                "gap": "none"
              },
              "data": {
                "testid": "p3"
              },
              "children": [
                {
                  "tag": "image",
                  "attrs": {
                    "src": "mug.jpg",
                    "alt": "Stoneware mug",
                    "ratio": 1.3333333333333333
                  }
                },
                {
                  "tag": "bare",
                  "attrs": {
                    "pad": "md",
                    "gap": "sm"
                  },
                  "children": [
                    {
                      "tag": "heading",
                      "variant": "5",
                      "content": [
                        "Stoneware mug"
                      ]
                    },
                    {
                      "tag": "text",
                      "variant": "body",
                      "content": [
                        {
                          "tag": "strong",
                          "content": [
                            "$22"
                          ]
                        }
                      ]
                    },
                    {
                      "tag": "text",
                      "variant": "muted",
                      "content": [
                        "Hand-glazed, 350 ml."
                      ]
                    },
                    {
                      "tag": "button",
                      "variant": "primary",
                      "on": {
                        "press": {
                          "action": "addToCart",
                          "args": [
                            "mug"
                          ]
                        }
                      },
                      "aria": {
                        "label": "Add Stoneware mug to cart"
                      },
                      "content": [
                        "Add to cart"
                      ]
                    }
                  ]
                }
              ]
            },
            {
              "tag": "card",
              "variant": "bordered",
              "attrs": {
                "pad": "none",
                "gap": "none"
              },
              "data": {
                "testid": "p4"
              },
              "children": [
                {
                  "tag": "image",
                  "attrs": {
                    "src": "shirt.jpg",
                    "alt": "Linen shirt",
                    "ratio": 1.3333333333333333
                  }
                },
                {
                  "tag": "bare",
                  "attrs": {
                    "pad": "md",
                    "gap": "sm"
                  },
                  "children": [
                    {
                      "tag": "flex",
                      "attrs": {
                        "dir": "row",
                        "justify": "between",
                        "align": "center",
                        "gap": "sm"
                      },
                      "children": [
                        {
                          "tag": "heading",
                          "variant": "5",
                          "content": [
                            "Linen shirt"
                          ]
                        },
                        {
                          "tag": "text",
                          "variant": "body",
                          "content": [
                            {
                              "tag": "badge",
                              "variant": "danger",
                              "content": [
                                "Sold out"
                              ]
                            }
                          ]
                        }
                      ]
                    },
                    {
                      "tag": "text",
                      "variant": "body",
                      "content": [
                        {
                          "tag": "strong",
                          "content": [
                            "$72"
                          ]
                        }
                      ]
                    },
                    {
                      "tag": "text",
                      "variant": "muted",
                      "content": [
                        "Garment-dyed European linen."
                      ]
                    },
                    {
                      "tag": "button",
                      "variant": "secondary",
                      "attrs": {
                        "disabled": true
                      },
                      "aria": {
                        "label": "Linen shirt is sold out"
                      },
                      "content": [
                        "Notify me"
                      ]
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    },
    {
      "tag": "card",
      "variant": "flat",
      "attrs": {
        "pad": "lg",
        "gap": "sm"
      },
      "children": [
        {
          "tag": "heading",
          "variant": "4",
          "content": [
            "Get 10% off your first order"
          ]
        },
        {
          "tag": "text",
          "variant": "muted",
          "content": [
            "One email a month. No spam, unsubscribe any time."
          ]
        },
        {
          "tag": "form",
          "on": {
            "submit": {
              "action": "subscribe"
            }
          },
          "children": [
            {
              "tag": "flex",
              "attrs": {
                "dir": "col",
                "align": "start",
                "gap": "sm"
              },
              "responsive": {
                "dir": [
                  {
                    "min": 640,
                    "value": "row"
                  }
                ],
                "align": [
                  {
                    "min": 640,
                    "value": "center"
                  }
                ]
              },
              "children": [
                {
                  "tag": "field",
                  "attrs": {
                    "type": "email",
                    "name": "email",
                    "label": "Email",
                    "placeholder": "you@example.com",
                    "required": true,
                    "grow": 1
                  }
                },
                {
                  "tag": "button",
                  "variant": "primary",
                  "attrs": {
                    "type": "submit"
                  },
                  "content": [
                    "Subscribe"
                  ]
                }
              ]
            }
          ]
        }
      ]
    },
    {
      "tag": "footer",
      "attrs": {
        "gap": "sm"
      },
      "children": [
        {
          "tag": "divider"
        },
        {
          "tag": "flex",
          "attrs": {
            "dir": "col",
            "justify": "between",
            "gap": "sm"
          },
          "responsive": {
            "dir": [
              {
                "min": 640,
                "value": "row"
              }
            ]
          },
          "children": [
            {
              "tag": "text",
              "variant": "caption",
              "content": [
                "© 2026 Lumen Goods"
              ]
            },
            {
              "tag": "links",
              "attrs": {
                "gap": "md"
              },
              "children": [
                {
                  "tag": "item",
                  "content": [
                    {
                      "tag": "link",
                      "attrs": {
                        "url": "/shipping"
                      },
                      "content": [
                        "Shipping"
                      ]
                    }
                  ]
                },
                {
                  "tag": "item",
                  "content": [
                    {
                      "tag": "link",
                      "attrs": {
                        "url": "/returns"
                      },
                      "content": [
                        "Returns"
                      ]
                    }
                  ]
                },
                {
                  "tag": "item",
                  "content": [
                    {
                      "tag": "link",
                      "attrs": {
                        "url": "/contact"
                      },
                      "content": [
                        "Contact"
                      ]
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }
  ]
}
''';

/// `storefront.jot` rendered with [JotlView].
class StorefrontView extends StatelessWidget {
  const StorefrontView({
    super.key,
    this.theme = const JotlTheme(),
    this.onEvent,
    this.onLink,
    this.imageBuilder,
    this.iconResolver,
    this.scrollable = true,
    this.padding = const EdgeInsets.all(16),
    this.width,
  });

  /// The parsed document, shared by every instance.
  static final JotlDocument document = JotlDocument.parse(storefrontIr);

  final JotlTheme theme;
  final JotlEventHandler? onEvent;
  final JotlLinkHandler? onLink;
  final JotlImageBuilder? imageBuilder;
  final JotlIconResolver? iconResolver;
  final bool scrollable;
  final EdgeInsetsGeometry padding;
  final double? width;

  @override
  Widget build(BuildContext context) => JotlView(
        document: document,
        theme: theme,
        onEvent: onEvent,
        onLink: onLink,
        imageBuilder: imageBuilder,
        iconResolver: iconResolver,
        scrollable: scrollable,
        padding: padding,
        width: width,
      );
}
