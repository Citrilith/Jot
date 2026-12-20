/// Renders JOTL documents, compiled to IR with `jotl compile --target ir`,
/// as native Flutter widgets.
library;

export 'src/document.dart';
export 'src/placeholder.dart';
export 'src/render.dart' show JotlFlow, JotlImage, JotlNodeView;
export 'src/rich_text.dart' show JotlRichText;
export 'src/scope.dart';
export 'src/theme.dart';
export 'src/view.dart';
export 'src/widgets/fields.dart' show JotlField, JotlForm, JotlFormState;
