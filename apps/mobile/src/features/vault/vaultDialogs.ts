import { Alert, Platform } from "react-native";

import { showConfirmDialog, showTextInputDialog } from "../../components/ConfirmDialogHost";

/** Asks for one line of text with the platform's own prompt. */
export function promptForVaultText(request: {
  readonly title: string;
  readonly initialValue: string;
  readonly confirmText: string;
  readonly onConfirm: (value: string) => void;
}): void {
  if (Platform.OS === "ios") {
    Alert.prompt(
      request.title,
      undefined,
      [
        { text: "Cancel", style: "cancel" },
        { text: request.confirmText, onPress: (value) => request.onConfirm(value ?? "") },
      ],
      "plain-text",
      request.initialValue,
    );
    return;
  }
  showTextInputDialog(request);
}

/** Confirms an action that removes something. */
export function confirmVaultRemoval(request: {
  readonly title: string;
  readonly message: string;
  readonly confirmText: string;
  readonly onConfirm: () => void;
}): void {
  if (Platform.OS === "ios") {
    Alert.alert(request.title, request.message, [
      { text: "Cancel", style: "cancel" },
      { text: request.confirmText, style: "destructive", onPress: request.onConfirm },
    ]);
    return;
  }
  showConfirmDialog({ ...request, destructive: true });
}
