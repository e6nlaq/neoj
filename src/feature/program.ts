import { Command } from "@commander-js/extra-typings";

import { createCompletionsCommand } from "@/feature/completions";
import { createContestCommand } from "@/feature/contest";
import { createDownloadCommand } from "@/feature/download";
import { createGenerateCommand } from "@/feature/generate";
import { createHandmadeCommand } from "@/feature/handmade";
import { applyHelpBanner } from "@/feature/help-banner";
import { createInitCommand } from "@/feature/init";
import { createLanguagesCommand } from "@/feature/languages";
import { createLoginCommand } from "@/feature/login";
import { createLogoutCommand } from "@/feature/logout";
import { createNextCommand, createPrevCommand } from "@/feature/neighbor";
import { createOpenCommand } from "@/feature/open";
import { createPruneCommand } from "@/feature/prune";
import { createPwdCommand } from "@/feature/pwd";
import { createResetCommand } from "@/feature/reset";
import { createResultCommand } from "@/feature/result";
import { createRunCommand } from "@/feature/run";
import { createServeCommand } from "@/feature/serve";
import { createStashCommand } from "@/feature/stash";
import { createStatusCommand } from "@/feature/status";
import { createSubmitCommand } from "@/feature/submit";
import { createTestCommand } from "@/feature/test";
import { createUserscriptCommand } from "@/feature/userscript";

import { description, version } from "../../package.json";

export function createProgram(): Command {
    const program = new Command();
    program.name("neoj").version(version).description(description);
    applyHelpBanner(program);
    // `neoj run` passes its arguments through to the program, which requires
    // the root command to stop parsing options at the subcommand.
    program.enablePositionalOptions();

    program.addCommand(createInitCommand());
    program.addCommand(createDownloadCommand());
    program.addCommand(createContestCommand());
    program.addCommand(createNextCommand());
    program.addCommand(createPrevCommand());
    program.addCommand(createOpenCommand());
    program.addCommand(createPwdCommand());
    program.addCommand(createHandmadeCommand());
    program.addCommand(createGenerateCommand());
    program.addCommand(createLoginCommand());
    program.addCommand(createLogoutCommand());
    program.addCommand(createStatusCommand());
    program.addCommand(createStashCommand());
    program.addCommand(createResetCommand());
    program.addCommand(createTestCommand());
    program.addCommand(createRunCommand());
    program.addCommand(createSubmitCommand());
    program.addCommand(createResultCommand());
    program.addCommand(createLanguagesCommand());
    program.addCommand(createUserscriptCommand());
    program.addCommand(createServeCommand());
    program.addCommand(createPruneCommand());
    program.addCommand(createCompletionsCommand(program));

    return program;
}
