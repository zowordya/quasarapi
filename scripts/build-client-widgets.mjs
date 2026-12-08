import {build} from 'esbuild';
await build({entryPoints:['scripts/client-widgets.entry.js'],bundle:true,minify:true,format:'iife',target:'es2022',outfile:'public/widgets.js',legalComments:'eof'});
console.log('Built local syntax highlighting and select widgets');
