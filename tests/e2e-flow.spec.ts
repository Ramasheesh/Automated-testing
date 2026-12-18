import { registerApiHealthAuthedTests, registerApiHealthPublicTests } from './api-health.spec';
import { registerAuthLoginAndSessionTests, registerAuthPublicTests } from './auth.spec';
import { registerValidationAuthedTests, registerValidationPublicTests } from './validation-errors.spec';

// Orchestrate all suites inside a single Chromium window & single tab with ONE login:
// Phase 1: Logged-out & public validation/API checks
registerAuthPublicTests();
registerValidationPublicTests();
registerApiHealthPublicTests();

// Phase 2: Single login & session persistence (back/forward/reload)
registerAuthLoginAndSessionTests();

// Phase 3: Authenticated validation, 404, and module API health checks using back/next
registerValidationAuthedTests();
registerApiHealthAuthedTests();
