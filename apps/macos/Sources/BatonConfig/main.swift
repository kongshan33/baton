import BatonCore
import Foundation

let args = Array(CommandLine.arguments.dropFirst())
guard args.count == 4 else { exit(64) }
try FileHandle.standardOutput.write(
  contentsOf:
    launchAgentPlist(node: args[0], cli: args[1], root: args[2], stateDir: args[3]))
