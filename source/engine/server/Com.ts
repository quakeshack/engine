/* global Buffer */

import { promises as fsPromises, existsSync, constants } from 'fs';

import Q from '../../shared/Q.ts';
import COM, { type PackFileEntry, type SearchPath } from '../common/Com.ts';

import { CorruptedResourceError } from '../common/Errors.ts';

export default class NodeCOM extends COM {

  /**
   * Loads a file, searching through registered search paths and packs.
   * @returns The file contents, or null when the file cannot be found.
   */
  override async LoadFile(filename: string): Promise<ArrayBuffer | null> {
    return await this.#findFile(filename, false);
  }

  /**
   * Loads a file that may well not exist, searching the same way as {@link NodeCOM#LoadFile}, but a miss prints nothing.
   * @returns The file contents, or null when the file cannot be found.
   */
  override async LoadOptionalFile(filename: string): Promise<ArrayBuffer | null> {
    return await this.#findFile(filename, true);
  }

  async #findFile(filename: string, optional: boolean): Promise<ArrayBuffer | null> {
    filename = filename.toLowerCase();

    // Loop over search paths in reverse
    for (let i = this.searchpaths.length - 1; i >= 0; i--) {
      const search = this.searchpaths[i];
      const netpath = search.filename ? `${search.filename}/${filename}` : filename;

      // 1) Search within pack files
      for (let j = search.pack.length - 1; j >= 0; j--) {
        const pak = search.pack[j];

        for (const file of pak) {
          if (file.name !== filename) {
            continue;
          }

          // Found a matching file in the PAK metadata
          if (file.filelen === 0) {
            // The file length is zero, return an empty buffer
            return new ArrayBuffer(0);
          }

          const packPath = `data/${search.filename !== '' ? search.filename + '/' : ''}pak${j}.pak`;

          let fd: Awaited<ReturnType<typeof fsPromises.open>> | undefined;
          try {
            // Open the .pak file
            fd = await fsPromises.open(packPath, 'r');

            // Read the bytes
            const buffer = Buffer.alloc(file.filelen);
            await fd.read(buffer, 0, file.filelen, file.filepos);

            this.sys.Print(`PackFile: ${packPath} : ${filename}\n`);
            return new Uint8Array(buffer).buffer;
          } catch (_error) {
            // If we can't open or read from the PAK, just continue searching
          } finally {
            if (fd) {
              await fd.close();
            }
          }
        }
      }

      // 2) Search directly on the filesystem
      const directPath = `data/${netpath}`;

      try {
        // Check if file is accessible
        await fsPromises.access(directPath, constants.F_OK);

        // If we got here, the file exists—read and return its contents
        const buffer = await fsPromises.readFile(directPath);
        this.sys.Print(`FindFile: ${netpath}\n`);
        return new Uint8Array(buffer).buffer;
      } catch (_error) {
        // Not accessible or doesn't exist—keep searching
      }
    }

    // If we exhaust all search paths and files, the file was not found
    if (!optional) {
      this.sys.Print(`FindFile: can't find ${filename}\n`);
    }

    return null;
  }

  /** The dedicated server reads and writes the file system directly. */
  override async InitStorage(): Promise<void> {
    // nothing to set up
  }

  override Shutdown(): void {
  }

  /**
   * Loads and parses a pack file.
   * @returns The parsed pack entries, or null when the pack file does not exist.
   */
  async LoadPackFile(packfile: string): Promise<PackFileEntry[] | null> {
    if (!existsSync(`data/${packfile}`)) { // synchronous: fs/promises has no exists, only an access() that throws
      return null;
    }

    const fd = await fsPromises.open(`data/${packfile}`, 'r');

    try {
      // Read and validate the pack file header
      const headerBuffer = Buffer.alloc(12);
      await fd.read(headerBuffer, 0, 12, 0);

      const header = new DataView(new Uint8Array(headerBuffer).buffer);
      if (header.getUint32(0, true) !== 0x4b434150) { // "PACK" magic number
        throw new CorruptedResourceError(packfile, 'not a valid pack file');
      }

      const dirofs = header.getUint32(4, true);
      const dirlen = header.getUint32(8, true);
      const numpackfiles = dirlen >> 6; // Each entry is 64 bytes

      const pack: PackFileEntry[] = [];

      if (numpackfiles > 0) {
        const infoBuffer = Buffer.alloc(dirlen);
        await fd.read(infoBuffer, 0, dirlen, dirofs);

        const uint8ArrayInfo = new Uint8Array(infoBuffer);
        const dv = new DataView(uint8ArrayInfo.buffer);

        for (let i = 0; i < numpackfiles; i++) {
          const offset = i << 6; // 64 bytes per entry

          pack.push({
            name: Q.memstr(uint8ArrayInfo.slice(offset, offset + 56)).toLowerCase(),
            filepos: dv.getUint32(offset + 56, true),
            filelen: dv.getUint32(offset + 60, true),
          });
        }
      }

      this.con.Print(`Added packfile ${packfile} (${numpackfiles} files)\n`);

      return pack;
    } finally {
      await fd.close();
    }
  }

  /**
   * Writes the first `len` bytes of `data` into the game directory searched last.
   * @returns whether the file was written
   */
  override async WriteFile(filename: string, data: ArrayLike<number>, len: number): Promise<boolean> {
    const filepath = `data/${this.searchpaths[this.searchpaths.length - 1].filename}/${filename.toLowerCase()}`;
    const bytes = new Uint8Array(len);

    for (let i = 0; i < len; i++) {
      bytes[i] = data[i];
    }

    try {
      await fsPromises.writeFile(filepath, bytes);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.sys.Print(`COM.WriteFile: failed on ${filename}, ${message}\n`);
      return false;
    }
    this.sys.Print(`COM.WriteFile: ${filename}\n`);
    return true;
  }

  /**
   * Writes a generated file next to the content it was derived from: the dedicated server has no
   * separate store, and a rebuilt file is meant to replace the outdated one on disk.
   * @returns whether the file was written
   */
  override async WriteGeneratedFile(filename: string, data: Uint8Array): Promise<boolean> {
    return await this.WriteFile(filename, data, data.length);
  }

  override async WriteTextFile(filename: string, data: string): Promise<boolean> {
    const filepath = `data/${this.searchpaths[this.searchpaths.length - 1].filename}/${filename.toLowerCase()}`;

    try {
      await fsPromises.writeFile(filepath, data);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.sys.Print(`COM.WriteTextFile: failed on ${filename}, ${message}\n`);
      return false;
    }
    this.sys.Print(`COM.WriteTextFile: ${filename}\n`);
    return true;
  }

  override async AddGameDirectory(dir: string): Promise<void> {
    const search: SearchPath = { filename: dir, pack: [] };
    for (let i = 0; ; i++) {
      const pak = await this.LoadPackFile(`${dir !== '' ? dir + '/' : ''}pak${i}.pak`);
      if (pak === null) {
        break;
      }
      search.pack[search.pack.length] = pak;
    }
    this.searchpaths[this.searchpaths.length] = search;
  }

  override Path_f(): void {
    this.con.Print('Current search path:\n');
    for (let i = this.searchpaths.length - 1; i >= 0; i--) {
      const s = this.searchpaths[i];
      this.con.Print(`  ${s.filename}/ (virtual Quake filesystem)\n`);
    }
  }
}

