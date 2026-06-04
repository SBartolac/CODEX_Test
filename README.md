# DICOM Field Renamer

A local web page for previewing and applying DICOM file names based on a field ID / beam name.
The default field ID tag is **Beam Name `(300A,00C2)`**, which covers beam names such as `T0.1`, `T0.2`, and similar treatment-field IDs.

## Run

```bash
npm start
```

Then open <http://localhost:3000>.

## Use

1. Paste the folder path that contains the DICOM files.
2. Choose whether to copy files into a new subfolder or rename them in place.
   - Copy mode is the default and safer option.
   - Rename mode changes the original files.
3. Keep the preferred tag as `300A00C2` unless your DICOM files store the field ID in a different tag.
4. Click **Preview changes** and review every proposed name.
5. Click **Apply selected action** when the preview looks correct.

The app sanitizes field IDs so they are safe as file names, preserves the original extension when present, and adds numeric suffixes when multiple files have the same field ID.

## Notes

This utility runs locally and reads folders from the machine where the Node server is running. A normal browser page cannot rename arbitrary local folders by itself, so the web UI talks to the local Node server to scan, copy, and rename files.
