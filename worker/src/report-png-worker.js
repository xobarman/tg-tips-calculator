import regular from '@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf';
import bold from '@expo-google-fonts/noto-sans/700Bold/NotoSans_700Bold.ttf';
import { renderPng } from './report-png.js';
export const renderWorkerPng = card => renderPng(card,[new Uint8Array(regular),new Uint8Array(bold)]);
