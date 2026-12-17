const commands = [];
const commandMap = new Map();

function cmd(opts, handler) {
  const command = {
    pattern: opts.pattern,
    alias: opts.alias || [],
    use: opts.use || '',
    desc: opts.desc || '',
    category: opts.category || 'general',
    react: opts.react || '',
    filename: opts.filename || '',
    dontAddCommandList: opts.dontAddCommandList || false,
    execute: handler,
  };
  commands.push(command);

  if (command.pattern) {
    commandMap.set(command.pattern.toLowerCase(), command);
    for (const a of command.alias) {
      commandMap.set(a.toLowerCase(), command);
    }
  }

  return command;
}

function findCommand(name) {
  return commandMap.get(name.toLowerCase());
}

module.exports = { cmd, commands, findCommand };