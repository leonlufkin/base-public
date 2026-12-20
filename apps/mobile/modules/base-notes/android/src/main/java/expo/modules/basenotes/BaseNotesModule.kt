package expo.modules.basenotes

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The note editor is PencilKit's, which Android does not have. The module
 * exists so JavaScript finds `BaseNotes` on every platform and can ask it.
 */
class BaseNotesModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("BaseNotes")

    Constants(
      "isAvailable" to false,
    )
  }
}
