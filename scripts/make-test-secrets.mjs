// TEST HARNESS ONLY - not part of the app. Encrypts mock credentials with
// this box's Electron safeStorage so live relay tests can use auth profiles.
import { app, safeStorage } from 'electron';
void app.whenReady().then(() => {
  for (const secret of process.argv.slice(2)) {
    console.log(secret + ' => ' + safeStorage.encryptString(secret).toString('base64'));
  }
  app.exit(0);
});
