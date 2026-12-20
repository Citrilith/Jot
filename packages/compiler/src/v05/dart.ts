/**
 * `--target flutter-dart`: a Dart file with the IR embedded as a string and a
 * `StatelessWidget` that renders it with `JotlView` from `jotl_flutter`.
 * Widget semantics stay in the runtime renderer; this is the thin wrapper form
 * (constructor-level codegen is planned for G4).
 */
import type { IRDocument } from './ir'

export interface DartOptions {
  /** Source file name, used for the class name and the header comment (e.g. `storefront.jot`). */
  sourceName: string
  /** The `--data` file, when the IR was rendered with data. */
  dataName?: string
  /** Overrides the generated widget's class name. */
  className?: string
}

function words(name: string): string[] {
  const base = name.replace(/^.*[\\/]/, '').replace(/\.jot$/, '')
  return base.split(/[^A-Za-z0-9]+/).filter(Boolean)
}

function pascal(name: string): string {
  const p = words(name)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join('')
  if (p === '') return 'Screen'
  return /^[A-Za-z]/.test(p) ? p : `Jotl${p}`
}

/** Widget names exported by `package:jotl_flutter` that a generated class must not shadow. */
const RESERVED = new Set(['JotlView', 'JotlNodeView'])

function widgetName(source: string): string {
  const name = `${pascal(source)}View`
  return RESERVED.has(name) ? name.replace(/View$/, 'ScreenView') : name
}

/** A Dart string literal for `text`: a raw triple-quoted string when that is safe. */
export function dartString(text: string): string {
  if (!text.includes("'''")) return `r'''\n${text}\n'''`
  const escaped = text
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\$/g, '\\$')
    .replace(/\n/g, '\\n')
  return `'${escaped}'`
}

export function irToDart(ir: IRDocument, options: DartOptions): string {
  const source = options.sourceName.replace(/^.*[\\/]/, '')
  const className = options.className ?? widgetName(source)
  const constName = `${className[0]!.toLowerCase()}${className.slice(1).replace(/View$/, '')}Ir`
  return `// GENERATED CODE — DO NOT EDIT.
// Source: ${source} (JOTL ${ir.jotl})
// Regenerate: jotl compile ${source} --target flutter-dart${options.dataName ? ` --data ${options.dataName.replace(/^.*[\\/]/, '')}` : ''} -o <this file>

import 'package:flutter/widgets.dart';
import 'package:jotl_flutter/jotl_flutter.dart';

/// The JOTL IR compiled from \`${source}\`.
const String ${constName} = ${dartString(JSON.stringify(ir, null, 2))};

/// \`${source}\` rendered with [JotlView].
class ${className} extends StatelessWidget {
  const ${className}({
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
  static final JotlDocument document = JotlDocument.parse(${constName});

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
`
}
