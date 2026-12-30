import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.cmd.disassemble.DisassembleCommand;
import ghidra.app.cmd.function.CreateFunctionCmd;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.listing.Function;
import java.io.PrintWriter;

public class DecompTargets extends GhidraScript {
    @Override
    protected void run() throws Exception {
        String[] args = getScriptArgs();
        String outPath = args[0];
        long base = currentProgram.getImageBase().getOffset();
        PrintWriter w = new PrintWriter(outPath, "UTF-8");
        DecompInterface dec = new DecompInterface();
        dec.toggleCCode(true);
        dec.toggleSyntaxTree(false);
        dec.openProgram(currentProgram);
        int ok = 0, fail = 0;
        for (int i = 1; i < args.length; i++) {
            String[] p = args[i].split(":");
            long s = Long.parseLong(p[0], 16);
            long e = Long.parseLong(p[1], 16);
            Address sa = toAddr(base + s);
            Address ea = toAddr(base + e - 1);
            try {
                // Stay inside the requested .pdata range, even for switch tables and tail calls.
                AddressSet range = new AddressSet(sa, ea);
                DisassembleCommand cmd = new DisassembleCommand(sa, range, true);
                cmd.enableCodeAnalysis(false);
                cmd.applyTo(currentProgram, monitor);
                new CreateFunctionCmd(sa).applyTo(currentProgram, monitor);
            } catch (Throwable t) {
                w.println("==== " + p[0] + "-" + p[1] + "  DISASM/CREATE FAILED: " + t);
                fail++;
                continue;
            }
            Function f = getFunctionAt(sa);
            w.println("==== " + p[0] + "-" + p[1] + (f == null ? "  (no function)" : "  " + f.getName()));
            if (f == null) {
                fail++;
                w.flush();
                continue;
            }
            DecompileResults r = dec.decompileFunction(f, 180, monitor);
            if (r != null && r.getDecompiledFunction() != null) {
                w.println(r.getDecompiledFunction().getC());
                ok++;
            } else {
                w.println("DECOMPILE FAILED: " + (r == null ? "null" : r.getErrorMessage()));
                fail++;
            }
            w.flush();
        }
        w.println("==== summary ok=" + ok + " fail=" + fail);
        w.close();
        dec.dispose();
        println("wrote " + outPath + " ok=" + ok + " fail=" + fail);
    }
}
