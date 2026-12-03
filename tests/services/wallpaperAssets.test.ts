import fs from 'fs';
import path from 'path';

const dir = path.join(__dirname, '..', '..', 'assets', 'images', 'wallpapers');
const source = fs.readFileSync(path.join(__dirname, '..', '..', 'services', 'wallpaperAssets.ts'), 'utf8');
const registered = [...source.matchAll(/^\s+(\w+): require\('@\/assets\/images\/wallpapers\/([\w-]+)\.jpg'\)/gm)];

describe('bundled wallpaper assets', () => {
  it('registers 20 wallpapers whose key matches the file name', () => {
    expect(registered).toHaveLength(20);
    for (const [, key, file] of registered) expect(key).toBe(file);
  });

  it('has a real JPEG on disk for every registered wallpaper and no unregistered extras', () => {
    const files = fs.readdirSync(dir).sort();
    expect(files).toEqual(registered.map(([, key]) => `${key}.jpg`).sort());
    for (const f of files) {
      const buf = fs.readFileSync(path.join(dir, f));
      expect([buf[0], buf[1]]).toEqual([0xff, 0xd8]); // JPEG magic
      expect(buf.length).toBeLessThan(700 * 1024);
    }
  });
});
