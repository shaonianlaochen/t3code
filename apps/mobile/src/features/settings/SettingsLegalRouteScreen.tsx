import { View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useNavigation } from "@react-navigation/native";
import { T3_CONNECT_INCLUDED } from "@t3tools/shared/connectBuild";
import { brand, attribution } from "@t3tools/shared/distribution";
import { useGT } from "gt-react-native";
import { SettingsLegalDocumentRouteScreen } from "./components/SettingsLegalDocumentRouteScreen";
import { LEGAL_URL } from "./lib/legal-document-url";

export function SettingsLegalRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  if (!T3_CONNECT_INCLUDED)
    return (
      <View className="flex-1 bg-sheet">
        <SheetHeader
          title={gt("Legal", { $context: "legal documents page title" })}
          accessibilityLabel={gt("Close legal document")}
          onClose={() => navigation.goBack()}
        />
        <View className="gap-2 p-5">
          <AppText className="text-lg font-semibold text-foreground">
            {brand.name} · {brand.zh}
          </AppText>
          <AppText className="text-foreground">{attribution}</AppText>
        </View>
      </View>
    );
  return (
    <SettingsLegalDocumentRouteScreen
      documentName={gt("Legal", { $context: "legal documents page title" })}
      documentUrl={LEGAL_URL}
    />
  );
}
