const major = Number(process.versions.node.split(".")[0]);
if (major !== 24) {
  // The version is spelled out because nvm for Windows doesn't read .nvmrc.
  console.error(
    `\nCoffeeChat AI needs Node 24, but this terminal is using Node ${process.versions.node}.\n` +
      "If you have nvm, run these two commands, then try again:\n\n  nvm install 24\n  nvm use 24\n\n" +
      "Otherwise, install Node 24 from https://nodejs.org and open a new terminal.\n",
  );
  process.exit(1);
}
