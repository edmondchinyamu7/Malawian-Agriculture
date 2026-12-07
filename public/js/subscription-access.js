/**
 * Ulimi wa Malawi | Universal free access
 *
 * Agricultural information and tools are free for every visitor.
 * Authentication remains available for personal accounts and saved work.
 * Administrator preview and administrator permissions are handled separately.
 */
import { hasAdminPreviewAccess } from './admin-preview.js';

async function initialiseFeatureAccess() {
  const main = document.querySelector('[data-requires-plan]');
  if (!main) return;

  // Legacy data attributes are tolerated during the transition, but no longer
  // gate public agricultural content behind a paid membership.
  main.dataset.accessGranted = 'true';
  main.dataset.currentPlan = 'free';

  let access = {
    plan_id: 'free',
    plan_name: 'Free access',
    ads_enabled: true,
    expires_at: null
  };

  try {
    if (await hasAdminPreviewAccess()) {
      access.is_admin_preview = true;
      access.access_label = 'Administrator full-access preview';
    }
  } catch (error) {
    console.warn('Administrator preview check skipped:', error?.message || error);
  }

  document.dispatchEvent(new CustomEvent('ulimi:subscription-access', { detail: access }));
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initialiseFeatureAccess, { once: true });
} else {
  initialiseFeatureAccess();
}
