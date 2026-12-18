#!/usr/bin/env node
import { brand } from "@t3tools/shared/distribution";

if (import.meta.main) {
  throw new Error(
    `npm publishing is disabled. Do not install ${brand.command} from the public registry.`,
  );
}
