// Runs before the web app's own code starts (Next.js instrumentation-client),
// so errors from the very first render are reported too (#21).
import { startMonitoring } from './lib/monitoring';

startMonitoring();
