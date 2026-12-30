import hudson.model.FreeStyleProject
import hudson.tasks.Shell
import jenkins.model.Jenkins
import java.util.concurrent.TimeUnit

// Only in a disposable, disconnected controller with no plugins, API tokens or host socket.
def instance = Jenkins.get()
instance.setNumExecutors(1)
Thread.start('lab-checks') {
    try {
        println "LAB_JENKINS_VERSION " + Jenkins.VERSION
        for (String name : ['A', 'wrong-digest', 'B']) {
            def project = instance.createProject(FreeStyleProject.class, "validate-" + name)
            project.buildersList.add(new Shell("sh /inputs/preflight.sh " + name))
            project.save()
            def build = project.scheduleBuild2(0).get(150, TimeUnit.SECONDS)
            println "LAB_BUILD " + name + " " + build.number + " " + build.result
            if (name == 'wrong-digest') {
                assert build.result.toString() == 'FAILURE'
                assert build.getLog(40).contains('ARTIFACT_DIGEST_MISMATCH')
            } else {
                assert build.result.toString() == 'SUCCESS'
                assert build.getLog(40).contains('ARTIFACT_READY')
            }
        }
        println 'LAB_CI_VERIFIED'
    } catch (Throwable failed) {
        println "LAB_CI_REJECTED " + failed.class.name
    }
}
