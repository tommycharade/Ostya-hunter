import {createContext} from "react";
import type {ArchitecturalProfile} from "../../shared/architectural-profiles";
import type {QualityMode} from "../../shared/design-quality";
export const QualityContext=createContext<{profile:ArchitecturalProfile|null;pending:boolean;mode:QualityMode;setMode:(m:QualityMode)=>void}|null>(null);
